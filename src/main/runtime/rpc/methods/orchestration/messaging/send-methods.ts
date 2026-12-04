import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import {
  dispatchReportMailbox,
  isDispatchReportType
} from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { SendParams } from './send-params'
import { isDispatchMutationMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { assertSendParamsDeliverable, assertSendRecipient } from './send-params-checks'
import { resolveMessageRun } from '../routing'
import {
  assertDispatchMailboxDeliverable,
  resolveBareOrchestrationRecipient,
  resolveRunBoundDispatchRecipient,
  type SendRecipientWarning
} from './recipient-routing'
import { replayAcceptedSend } from './send-replay'
import { sendRemoteMessage } from '../../../../orchestration/legacy-remote/send-remote'
import { withPeerMailSend } from './peer-mail-send'
import { routeBotMail } from './bot-chat-address'
import { prepareSessionRecipient } from './session-recipient'
import { sendRecipientRefusal } from './legacy-attachment-recipient-refusal'
import { sendPointToPointMessage } from './send-point-to-point'
import { sendGroupMessage } from './send-group'
import { sendWorkerControlMail, withUnavailableSendInterrupt } from './worker-turn-interrupt'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import { assertLifecycleCallerIsNotAnotherParty } from './lifecycle-caller-fence'
import { resolveWorkerReporterIdentity } from '../../../../orchestration/workers/reports/reminted-worker-reporter'
import { assertFollowUpForItem, splitForItem, startWorkerFollowUp } from './worker-follow-up'
import { finishedWorkerSend, refuseFinishedRemoteWorker } from './finished-worker-mail'
import { relayedDeliveryUnknownWarning, withDeliveryHoldWarning } from './send-delivery-hold'
import {
  followThroughWorkerReport,
  passHeldWorkerMail,
  settledDispatchId
} from './settled-worker-follow-through'
import { recordWorkerStatusNoteIfOwnCoordinator } from './worker-status-note'
import { sentSessionRequestRouting } from './sent-session-request-journal'

export const ORCHESTRATION_SEND_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.send',
    access: {
      kind: 'writes',
      caller: 'from',
      callerPane: 'senderPaneKey',
      server: 'on',
      targets: { to: 'party', threadId: 'message', run: 'run', payload: 'dispatch' }
    },
    permission: 'workspace',
    share: 'not-shared',
    params: SendParams,
    replay: (params, { runtime, replayedMutationReceipt, orchestrationMutation }) =>
      replayAcceptedSend(runtime, params, replayedMutationReceipt, orchestrationMutation),
    handler: withPeerMailSend(async (params, context) => {
      const {
        runtime,
        revalidateLegacyCoordinator,
        orchestrationCompatibilityCallerAuthority,
        recordMutationReceipt,
        orchestrationCaller,
        orchestrationCompatibilityEvidence
      } = context
      const db = runtime.getOrchestrationDb()
      const from = params.from ?? 'unknown'
      const reporter = resolveWorkerReporterIdentity(runtime, db, {
        from,
        authority: orchestrationCompatibilityCallerAuthority,
        hasSessionCaller: Boolean(orchestrationCaller),
        evidence: orchestrationCompatibilityEvidence
      })
      const sender = orchestrationCallerIdentity(runtime, {
        handle: from,
        session: orchestrationCaller,
        paneKey: reporter.paneKey
      })
      const senderPaneKey = sender.paneKey ?? undefined
      // Why: a session caller was already bound to its own identity at the dispatch entry.
      if (isDispatchMutationMessageType(params.type) && !orchestrationCaller) {
        assertLifecycleCallerIsNotAnotherParty(runtime, {
          from,
          fromPaneKey: senderPaneKey,
          evidence: orchestrationCompatibilityEvidence
        })
      }
      const processIncarnation = () => reporter.processIncarnation() ?? undefined
      const remoteAttachment = senderPaneKey
        ? db.findActiveRemoteAttachmentForPane(senderPaneKey)
        : undefined
      if (remoteAttachment && senderPaneKey) {
        return sendRemoteMessage({
          params,
          runtime,
          db,
          from,
          senderPaneKey,
          remoteAttachment,
          processIncarnation: processIncarnation(),
          signal: context.signal
        })
      }

      refuseFinishedRemoteWorker(db, { address: from, paneKey: senderPaneKey }, params.to)
      const runGroup =
        params.to && isGroupAddress(params.to) && !params.to.toLowerCase().startsWith('@worktree:')
      // Run groups validate their own audience; message scope cannot select a parent Dispatch.
      let routing = resolveMessageRun(runtime, {
        sender,
        to: params.to,
        runId: runGroup ? undefined : params.run,
        payload: runGroup ? undefined : params.payload,
        type: params.type
      })
      const finished = runGroup
        ? undefined
        : finishedWorkerSend(db, { ...sender, processIncarnation }, routing, params)
      ;({ params, routing } = finished ?? { params, routing })
      assertSendParamsDeliverable(params)

      let to = params.to
      if (
        routing.run &&
        (!to ||
          ((params.type === 'worker_done' || params.type === 'heartbeat') && routing.dispatchId))
      ) {
        const reporting =
          routing.dispatchId && isDispatchReportType(params.type)
            ? db.getDispatchContextById(routing.dispatchId)
            : undefined
        to = reporting ? dispatchReportMailbox(db, reporting) : `run:${routing.run.id}`
      }
      assertSendRecipient(to, routing)

      // `--to dispatch:<id> --item <n>`: new work for that item, which only a follow-up can take.
      const { forItem, params: forParams } = splitForItem(to, params)
      params = forParams
      const botRoute = await routeBotMail(context, { params, from, to, sender, routing })
      if ('receipt' in botRoute) {
        return botRoute.receipt
      }
      to = botRoute.to
      params = botRoute.body === undefined ? params : { ...params, body: botRoute.body }

      const sendWarnings: SendRecipientWarning[] = []
      let messageRunId = routing.run?.id
      const { capture, planFollowUp } = sentSessionRequestRouting(
        runtime,
        to,
        orchestrationCaller,
        params
      )
      const sentSessionRequest = capture && (await capture)
      if (!isGroupAddress(to) && !to.startsWith('run:') && !to.startsWith('dispatch:')) {
        const recipient = resolveBareOrchestrationRecipient({
          runtime,
          db,
          handle: to,
          senderRunId: routing.run?.id,
          senderCoordinates: (runId) => db.getCoordinatedRun(sender, runId) !== undefined,
          explicitRunId: params.run,
          terminalRecipient: await prepareSessionRecipient(runtime, to, revalidateLegacyCoordinator)
        })
        if (!recipient.ok) {
          throw sendRecipientRefusal(db, to, recipient)
        }
        // A paired Orca's former worker may since have taken up local work; it is no longer its to reach.
        if (
          orchestrationCaller?.kind === 'peer' &&
          recipient.runId !== orchestrationCaller.peerRun.run_id
        ) {
          throw new OrchestrationError(
            'forbidden',
            `${params.to} now works outside the Run ${orchestrationCaller.peerRun.home_label} coordinates here. No effects were applied.`,
            { effectsApplied: false }
          )
        }
        to = recipient.to
        messageRunId = recipient.runId
        if (recipient.warning) {
          sendWarnings.push(recipient.warning)
        }
      }
      const withSendWarnings = <T extends object>(
        receipt: T
      ): T & { warnings?: SendRecipientWarning[] } =>
        sendWarnings.length > 0 ? { ...receipt, warnings: sendWarnings } : receipt

      if (!isGroupAddress(to)) {
        const passiveNote = recordWorkerStatusNoteIfOwnCoordinator(
          { db, dispatchId: routing.dispatchId, finished: Boolean(finished), from, senderPaneKey },
          { to, params, forItem, recordMutationReceipt, withSendWarnings }
        )
        if (passiveNote) {
          return passiveNote
        }
        let addressedDispatchId = to.startsWith('dispatch:')
          ? to.slice('dispatch:'.length)
          : undefined
        const federatedTarget =
          addressedDispatchId && to === `dispatch:${addressedDispatchId}`
            ? db.getFederatedDispatch(addressedDispatchId)
            : undefined
        assertFollowUpForItem(forItem, !federatedTarget)
        // Federated targets perform their own liveness check before relaying.
        if (addressedDispatchId && !federatedTarget) {
          const plan = planFollowUp(addressedDispatchId)
          assertFollowUpForItem(forItem, plan?.kind === 'start')
          // Only a settled worker awaits; mail to a working one stays synchronous until it is inserted.
          const followUp =
            plan?.kind === 'start'
              ? await startWorkerFollowUp({
                  ctx: context,
                  db,
                  plan,
                  from,
                  message: params,
                  forItem
                })
              : plan
          assertFollowUpForItem(forItem, followUp?.kind === 'started')
          // The mail started the worker's next turn itself, so nothing holds it; `next` stays last.
          if (followUp?.kind === 'started') {
            if (typeof followUp.receipt.dispatchId === 'string') {
              passHeldWorkerMail(runtime, db, followUp.receipt.dispatchId)
            }
            return withUnavailableSendInterrupt(followUp.receipt, params.interrupt)
          }
          addressedDispatchId = followUp?.dispatchId ?? addressedDispatchId
          to = `dispatch:${addressedDispatchId}`
          assertDispatchMailboxDeliverable(runtime, db, addressedDispatchId)
          const runBound = resolveRunBoundDispatchRecipient(
            runtime,
            db,
            addressedDispatchId,
            params.run
          )
          if (runBound) {
            to = runBound.to
            messageRunId = runBound.runId
            sendWarnings.push(runBound.warning)
          }
        }
        if (federatedTarget) {
          sendWarnings.push(relayedDeliveryUnknownWarning(to))
        }
        const federatedControl = sendWorkerControlMail({
          params,
          runtime,
          db,
          from,
          to,
          messageRunId,
          revalidateLegacyCoordinator,
          recordMutationReceipt,
          withSendWarnings
        })
        if (federatedControl !== undefined) {
          return federatedControl
        }
        // Before storing, as arrival does: a waiter the nudge resolves is gone by the time the receipt reads.
        const takenByWaiter = runtime.hasMessageWaiterFor(to, params.type ?? 'status')
        const { receipt: sent, finishPublication } = sendPointToPointMessage({
          params,
          runtime,
          db,
          from,
          to,
          dispatchId: routing.dispatchId,
          messageRunId,
          senderPaneKey,
          legacyCoordinatorRunId: context.legacyCoordinatorRunId,
          resolveProcessIncarnation: processIncarnation,
          revalidateLegacyCoordinator,
          recordMutationReceipt,
          markWorkerDoneMutationEffectFree: context.markWorkerDoneMutationEffectFree,
          takenByWaiter,
          sentSessionRequest: federatedTarget ? null : sentSessionRequest,
          mutationReceiptKey: context.orchestrationMutation,
          withSendWarnings: (sent) =>
            finished?.receipt(withSendWarnings(sent)) ?? withSendWarnings(sent)
        })
        followThroughWorkerReport(
          runtime,
          db,
          params.type === 'worker_done' ? settledDispatchId(sent) : undefined
        )
        // Read only once the mail is stored: an await before it could let the worker settle and miss it.
        const deliveryReceipt =
          federatedTarget || params.type === 'worker_done' || params.type === 'heartbeat'
            ? sent
            : withDeliveryHoldWarning(sent, runtime, db, to, takenByWaiter)
        return finishPublication ? finishPublication(deliveryReceipt) : deliveryReceipt
      }
      return sendGroupMessage({
        params,
        runtime,
        db,
        from,
        groupAddress: to,
        sender,
        senderPaneKey,
        senderRunId: routing.run?.id,
        explicitRunId: params.run,
        legacyCoordinatorRunId: context.legacyCoordinatorRunId,
        revalidateLegacyCoordinator,
        recordMutationReceipt,
        withSendWarnings
      })
    })
  })
]
