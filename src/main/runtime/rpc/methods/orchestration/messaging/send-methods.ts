import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import {
  dispatchReportMailbox,
  isDispatchReportType
} from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import { SendParams } from './send-params'
import { isDispatchMutationMessageType } from '#shared/rpc-contract/orchestration/orchestration-params'
import { assertSendParamsDeliverable, assertSendRecipient } from './send-params-checks'
import { resolveMessageRun, type MessageRouting } from '../routing'
import {
  assertDispatchMailboxDeliverable,
  resolveBareOrchestrationRecipient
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
import { joinsWorkersItMails } from '../../../../../bots/turns/bot-read-for'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import { unlinkedOnPairedComputer, withQuestionLink } from '../worker/start/worker-question-link'
import { withSendDispatchQuestion } from './send-question-link'
import {
  resolveDeliverableLocalDispatch,
  resolveLocalDispatchSendTarget
} from './send-dispatch-target'
import { assertLifecycleCallerIsNotAnotherParty } from './lifecycle-caller-fence'
import { resolveWorkerReporterIdentity } from '../../../../orchestration/workers/reports/reminted-worker-reporter'
import { assertFollowUpForItem, splitForItem, workingWorkerIsOnItem } from './worker-follow-up'
import { finishedWorkerSend, refuseFinishedRemoteWorker } from './finished-worker-mail'
import { admitPointToPointDelivery, finishPointToPointReceipt } from './send-delivery-admission'
import { relayedDeliveryUnknownWarning } from './send-delivery-hold'
import { recordWorkerStatusNoteIfOwnCoordinator } from './worker-status-note'
import { sentSessionRequestRouting } from './sent-session-request-journal'
import { prepareGroupMailBinding } from '../../../../../bots/groups/bot-group-peer-mail-binding'
import { withRecipientWarnings, type SendRecipientWarning } from './send-recipient-warning'
import { isCallerUnverified } from './sender-proof'

function nestedQuestionSender(
  params: { from?: string; to?: string; type?: string },
  dispatch: MessageRouting['dispatch'],
  senderPaneKey: string | undefined
): MessageRouting['dispatch'] {
  return !params.to &&
    params.type === 'question' &&
    params.from &&
    dispatch?.creator_dispatch_id &&
    isDispatchAssignee(dispatch, params.from, senderPaneKey)
    ? dispatch
    : undefined
}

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
    callers: { phone: 'refused', teammate: 'refused' },
    params: SendParams,
    replay: replayAcceptedSend,
    handler: withPeerMailSend(async (params, context) => {
      const {
        runtime,
        revalidateLegacyCoordinator,
        orchestrationCompatibilityCallerAuthority,
        recordMutationReceipt,
        orchestrationCaller,
        orchestrationCompatibilityEvidence
      } = context
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const from = params.from ?? 'unknown'
      const reporter = resolveWorkerReporterIdentity(runtime, db, {
        from,
        authority: orchestrationCompatibilityCallerAuthority,
        sessionCaller: orchestrationCaller,
        evidence: orchestrationCompatibilityEvidence
      })
      const sender = orchestrationCallerIdentity(runtime, {
        handle: from,
        session: orchestrationCaller,
        paneKey: reporter.paneKey
      })
      const senderPaneKey = sender.paneKey ?? undefined
      const senderUnverified = isCallerUnverified(runtime, from, reporter.paneKey, context)
      // Why: a session caller was already bound to its own identity at the dispatch entry.
      if (isDispatchMutationMessageType(params.type) && !orchestrationCaller) {
        assertLifecycleCallerIsNotAnotherParty(runtime, {
          from,
          fromPaneKey: senderPaneKey,
          evidence: orchestrationCompatibilityEvidence
        })
      }
      const processIncarnation = () => reporter.processIncarnation() ?? undefined
      const remoteAttachment =
        senderPaneKey && db.remoteStops.findActiveRemoteAttachmentForPane(senderPaneKey)
      if (remoteAttachment && senderPaneKey) {
        return sendRemoteMessage({
          params,
          runtime,
          db,
          from,
          senderUnverified,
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
            ? db.dispatches.getDispatchContextById(routing.dispatchId)
            : undefined
        to = reporting ? dispatchReportMailbox(db, reporting) : `run:${routing.run.id}`
      }
      assertSendRecipient(to, routing)

      // `--to dispatch:<id> --item <n>`: new work for that item, which only a follow-up can take.
      const { forItem, params: forParams } = splitForItem(to, params)
      params = forParams
      const botRoute = await routeBotMail(context, {
        params,
        from,
        senderUnverified,
        to,
        sender,
        routing
      })
      if ('receipt' in botRoute) {
        return botRoute.receipt
      }
      const askingWorker = nestedQuestionSender(params, routing.dispatch, senderPaneKey)
      const resolveMailbox = () =>
        askingWorker ? dispatchReportMailbox(db, askingWorker) : botRoute.to
      to = resolveMailbox()
      params = botRoute.body === undefined ? params : { ...params, body: botRoute.body }

      const sendWarnings: SendRecipientWarning[] = []
      let redirectedDispatchId: string | undefined
      let messageRunId = routing.run?.id
      const { capture, planFollowUp } = sentSessionRequestRouting(
        runtime,
        to,
        orchestrationCaller,
        params
      )
      const sentSessionRequest = capture && (await capture)
      // A worker's own report is no work it hands on.
      const joining = isDispatchMutationMessageType(params.type)
        ? undefined
        : joinsWorkersItMails(runtime, sessionCallerOf(orchestrationCaller)?.sessionId)
      const joinWorker = joining && (await joining)
      // The parent can finish during the waits above.
      to = resolveMailbox()
      // Resolve bare mailboxes after the room turn lookup, so no chat can move before storage.
      const bare = !isGroupAddress(to) && !to.startsWith('run:') && !to.startsWith('dispatch:')
      const binding = bare ? await prepareGroupMailBinding(runtime, orchestrationCaller) : undefined
      if (bare) {
        const recipient = resolveBareOrchestrationRecipient({
          runtime,
          db,
          handle: to,
          senderRunId: routing.run?.id,
          senderCoordinates: (runId) => db.runs.getCoordinatedRun(sender, runId) !== undefined,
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
        ;({ to, runId: messageRunId, redirectedDispatchId } = recipient)
        if (recipient.warning) {
          sendWarnings.push(recipient.warning)
        }
      }
      const withSendWarnings = withRecipientWarnings(sendWarnings)

      if (!isGroupAddress(to)) {
        const passiveNote = recordWorkerStatusNoteIfOwnCoordinator(
          { db, dispatchId: routing.dispatchId, finished: Boolean(finished), from, senderPaneKey },
          { to, params, forItem, recordMutationReceipt, withSendWarnings }
        )
        if (passiveNote) {
          return passiveNote
        }
        let addressedDispatchId = to.startsWith('dispatch:') ? to.slice(9) : undefined
        const federatedTarget = addressedDispatchId
          ? db.federatedDispatches.getFederatedDispatch(addressedDispatchId)
          : undefined
        assertFollowUpForItem(forItem, !federatedTarget)
        if (addressedDispatchId && !federatedTarget) {
          // Immediate delivery is live-only: never resurrect a finished worker as a follow-up.
          const targetArgs = {
            ctx: context,
            runtime,
            db,
            addressedDispatchId,
            from,
            senderUnverified,
            params,
            forItem,
            planFollowUp: params.delivery === 'immediate' ? () => undefined : planFollowUp
          }
          const alreadyOnItem =
            forItem !== undefined && (await workingWorkerIsOnItem({ ...targetArgs, forItem }))
          const target = resolveLocalDispatchSendTarget({ ...targetArgs, alreadyOnItem })
          const resolved = target instanceof Promise ? await target : target
          if (resolved.kind === 'started') {
            return withUnavailableSendInterrupt(resolved.receipt, params.interrupt)
          }
          const deliverable = resolveDeliverableLocalDispatch(
            runtime,
            db,
            resolved.dispatchId,
            sender,
            params.run
          )
          if (askingWorker && deliverable.runId !== askingWorker.run_id) {
            // The parent reads another Run, which cannot hand the question back to this one.
            addressedDispatchId = undefined
            to = `run:${askingWorker.run_id}`
          } else {
            addressedDispatchId = resolved.dispatchId
            to = deliverable.to
            // Only an implicit helper question should follow its parent back to the Run.
            redirectedDispatchId =
              askingWorker || to.startsWith('run:') ? addressedDispatchId : undefined
            messageRunId = deliverable.runId
            sendWarnings.push(...deliverable.warnings)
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
          senderUnverified,
          to,
          messageRunId,
          revalidateLegacyCoordinator,
          recordMutationReceipt,
          withSendWarnings: (sent) =>
            withQuestionLink(
              params.forQuestion ? unlinkedOnPairedComputer(params.forQuestion) : undefined,
              withSendWarnings(sent)
            )
        })
        if (federatedControl !== undefined) {
          return federatedControl
        }
        const withSendReceipt = withSendDispatchQuestion(
          {
            ctx: context,
            from,
            dispatchId: addressedDispatchId,
            forQuestion: params.forQuestion,
            revalidateLegacyCoordinator
          },
          withSendWarnings
        )
        const fed = Boolean(federatedTarget)
        // A Dispatch's worker reply already roots through that Dispatch.
        const bindGroupMail = addressedDispatchId
          ? () => undefined
          : (binding ?? (await prepareGroupMailBinding(runtime, orchestrationCaller)))
        const admit = admitPointToPointDelivery(context, to, params, fed, addressedDispatchId)
        const takenByWaiter = admit instanceof Promise ? await admit : admit
        if (admit instanceof Promise && addressedDispatchId) {
          assertDispatchMailboxDeliverable(runtime, db, addressedDispatchId)
        }
        const sent = sendPointToPointMessage({
          params,
          runtime,
          db,
          from,
          senderUnverified,
          to,
          dispatchId: routing.dispatchId,
          redirectedDispatchId,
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
          withSendWarnings: (s) => finished?.receipt(withSendReceipt(s)) ?? withSendReceipt(s),
          bindGroupMail,
          joinWorker
        })
        return finishPointToPointReceipt(runtime, to, sent, takenByWaiter, fed, params.type)
      }
      return sendGroupMessage({
        params,
        runtime,
        db,
        from,
        senderUnverified,
        groupAddress: to,
        sender,
        senderPaneKey,
        senderRunId: routing.run?.id,
        explicitRunId: params.run,
        legacyCoordinatorRunId: context.legacyCoordinatorRunId,
        revalidateLegacyCoordinator,
        recordMutationReceipt,
        withSendWarnings,
        joinWorker
      })
    })
  })
]
