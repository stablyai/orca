import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import {
  dispatchReportMailbox,
  isDispatchReportType
} from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { orchestrationSkillRecoveryData } from '../../../../../../shared/orchestration/orchestration-rpc-contract'
import { SendParams } from './send-params'
import type { WorkerInterruptReceipt } from '../../../../../../shared/orchestration/workers/worker-interrupt-send'
import { isDispatchMutationMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { assertSendParamsDeliverable } from './send-params-checks'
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
import { sendWithWorkerInterrupt, refuseWorkerInterrupt } from './worker-turn-interrupt'
import { sendGroupMessage } from './send-group'
import { sendFederatedControlMail } from '../../../../orchestration/legacy-remote-home/send-control-mail'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import { assertLifecycleCallerIsNotAnotherParty } from './lifecycle-caller-fence'
import { resolveWorkerReporterIdentity } from '../../../../orchestration/workers/reports/reminted-worker-reporter'
import {
  assertFollowUpForItem,
  planWorkerFollowUp,
  splitForItem,
  startWorkerFollowUp
} from './worker-follow-up'
import { finishedWorkerSend, refuseFinishedRemoteWorker } from './finished-worker-mail'
import { relayedDeliveryUnknownWarning, withDeliveryHoldWarning } from './send-delivery-hold'
import {
  followThroughWorkerReport,
  passHeldWorkerMail,
  settledDispatchId
} from './settled-worker-follow-through'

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
    params: SendParams,
    replay: (params, { runtime, replayedMutationReceipt }) =>
      replayAcceptedSend(runtime, params, replayedMutationReceipt),
    handler: withPeerMailSend(async (params, context) => {
      const {
        runtime,
        legacyCoordinatorRunId,
        revalidateLegacyCoordinator,
        orchestrationCompatibilityCallerAuthority,
        recordMutationReceipt,
        markWorkerDoneMutationEffectFree,
        orchestrationCaller,
        orchestrationCompatibilityEvidence,
        orchestrationMutation,
        signal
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
        if (params.interrupt) {
          throw refuseWorkerInterrupt('The sender is using a legacy paired-server connection.')
        }
        return sendRemoteMessage({
          params,
          runtime,
          db,
          from,
          senderPaneKey,
          remoteAttachment,
          processIncarnation: processIncarnation(),
          signal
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
      if (!to) {
        throw new OrchestrationError(
          'run_required',
          'No recipient or active Dispatch Run could be resolved. No effects were applied.',
          orchestrationSkillRecoveryData()
        )
      }

      // `--to dispatch:<id> --item <n>`: new work for that item, which only a follow-up can take.
      const { forItem, params: forParams } = splitForItem(to, params)
      params = forParams
      const botRoute = await routeBotMail(context, { params, from, to, sender, routing })
      if ('receipt' in botRoute) {
        return botRoute.receipt
      }
      to = botRoute.to
      if (botRoute.body !== undefined) {
        params = { ...params, body: botRoute.body }
      }

      const sendWarnings: SendRecipientWarning[] = []
      let messageRunId = routing.run?.id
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
          const plan = params.interrupt
            ? undefined
            : planWorkerFollowUp(db, addressedDispatchId, params.type ?? 'status')
          assertFollowUpForItem(forItem, plan?.kind === 'start')
          // Only a settled worker awaits; mail to a working one stays synchronous until it is inserted.
          const followUp =
            plan?.kind === 'start'
              ? await startWorkerFollowUp({
                  ctx: {
                    runtime,
                    orchestrationCompatibilityEvidence,
                    orchestrationCaller,
                    orchestrationMutation
                  },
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
            return followUp.receipt
          }
          if (followUp) {
            addressedDispatchId = followUp.dispatchId
            to = `dispatch:${addressedDispatchId}`
          }
          if (!params.interrupt) {
            assertDispatchMailboxDeliverable(runtime, db, addressedDispatchId)
          }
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
          if (params.interrupt) {
            throw refuseWorkerInterrupt(
              'This legacy paired-server Dispatch cannot be interrupted from here.'
            )
          }
          sendWarnings.push(relayedDeliveryUnknownWarning(to))
        }
        const federatedControl = sendFederatedControlMail({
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
        const recipient = to
        const messageType = params.type ?? 'status'
        const waitingForMail = () =>
          runtime.hasMessageWaiterFor(recipient, messageType, params.interrupt === true)
        let takenByWaiter = false
        const send = (
          interrupt?: WorkerInterruptReceipt,
          deferNudge?: (nudge: () => void) => void
        ): unknown => {
          // Before storing: a waiter the nudge resolves is gone by the time the receipt reads.
          takenByWaiter = waitingForMail()
          return sendPointToPointMessage({
            params,
            runtime,
            db,
            from,
            to: recipient,
            dispatchId: routing.dispatchId,
            messageRunId,
            senderPaneKey,
            legacyCoordinatorRunId,
            resolveProcessIncarnation: processIncarnation,
            revalidateLegacyCoordinator,
            recordMutationReceipt,
            markWorkerDoneMutationEffectFree,
            deferNudge: params.interrupt
              ? (nudge) => {
                  const wake = () => {
                    const observedOnly =
                      runtime.hasMessageWaiterFor(recipient, messageType) && !waitingForMail()
                    nudge()
                    if (observedOnly) {
                      runtime.deliverPendingMessagesForHandle(recipient)
                    }
                  }
                  if (deferNudge) {
                    deferNudge(wake)
                  } else {
                    wake()
                  }
                }
              : deferNudge,
            withSendWarnings: (sent) => {
              const receipt = withSendWarnings(interrupt ? { ...sent, interrupt } : sent)
              return finished?.receipt(receipt) ?? receipt
            }
          })
        }
        const sent =
          params.interrupt && addressedDispatchId
            ? await sendWithWorkerInterrupt(
                runtime,
                db,
                { dispatchId: addressedDispatchId, mailbox: recipient },
                signal,
                revalidateLegacyCoordinator,
                waitingForMail,
                send
              )
            : send()
        followThroughWorkerReport(
          runtime,
          db,
          params.type === 'worker_done' ? settledDispatchId(sent) : undefined
        )
        // Read only once the mail is stored: an await before it could let the worker settle and miss it.
        return federatedTarget || params.type === 'worker_done' || params.type === 'heartbeat'
          ? sent
          : withDeliveryHoldWarning(sent, runtime, db, recipient, takenByWaiter)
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
        legacyCoordinatorRunId,
        revalidateLegacyCoordinator,
        recordMutationReceipt,
        withSendWarnings
      })
    })
  })
]
