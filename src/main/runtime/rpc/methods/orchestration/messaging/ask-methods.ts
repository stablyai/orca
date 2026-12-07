import { dropReaderlessRunQuestions } from '../../../../orchestration/db/questions/readerless-run-questions'
import { deletedCoordinatorChat } from './deleted-coordinator-chat'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { clampOrchestrationAskTimeoutMs } from '../../../../../../shared/orchestration/mailbox/orchestration-ask-timeout'
import { isGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import { dispatchReportMailbox } from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { AskParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { rejectFederatedExplicitTarget } from '../routing'
import { askRemoteRunHome } from '../../../../orchestration/legacy-remote/ask-remote'
import {
  mailboxAddressOf,
  runCoordinatorKey
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveOrchestrationParty } from '../../../../orchestration/addressing/orchestration-party'
import { assertLifecycleCallerIsNotAnotherParty } from './lifecycle-caller-fence'
import { assertWorkerCanReport } from '../../../../orchestration/workers/reports/worker-report-admission'
import { resolveWorkerReporterIdentity } from '../../../../orchestration/workers/reports/reminted-worker-reporter'
import { finishedWorkerDispatch, refuseFinishedRemoteWorker } from './finished-worker-mail'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import {
  askedQuestionReceipt,
  waitForQuestionAnswer
} from '../../../../orchestration/mailbox/questions/question-answer-delivery'

export const ORCHESTRATION_ASK_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.ask',
    access: {
      kind: 'writes',
      caller: 'from',
      targets: { to: 'party', resume: 'message', run: 'run' }
    },
    permission: 'workspace',
    share: 'not-shared',
    params: AskParams,
    handler: async (
      params,
      {
        runtime,
        signal,
        recordMutationReceipt,
        orchestrationCaller,
        orchestrationCompatibilityEvidence,
        callerScope
      }
    ) => {
      // Group addresses cannot select an unambiguous first answerer.
      if (params.to && isGroupAddress(params.to)) {
        throw new OrchestrationError(
          'invalid_argument',
          'ask does not support group addresses; ask your owning run:<id>, or use send for a non-blocking fan-out within your Run.'
        )
      }

      const workerAdmission =
        callerScope?.kind === 'worker-lifecycle' ? callerScope.admission : undefined
      const db = runtime.getOrchestrationDb()
      const from = params.from ?? 'unknown'
      // Echo the clamped budget on every return so callers report time actually waited.
      const timeoutMs = clampOrchestrationAskTimeoutMs(params.timeoutMs)
      // A runtime restart can reissue a surviving worker PTY's handle; recover it by exact incarnation.
      // A resumed question's server-owned Dispatch can select which of the handle's recorded histories
      // to try, but recovery still proves that Dispatch's handle, pane, host, process and custody.
      const reporter = resolveWorkerReporterIdentity(runtime, db, {
        from,
        authority: undefined,
        hasSessionCaller: Boolean(orchestrationCaller),
        evidence: orchestrationCompatibilityEvidence,
        candidateDispatchId: params.resume ? db.getQuestion(params.resume)?.dispatch_id : undefined
      })
      const paneKey = reporter.paneKey ?? undefined
      // A recovered asker's stale handle names no process, so each answer take re-proves the recovery.
      const callerCurrent =
        workerAdmission || reporter.recovered
          ? () => {
              try {
                workerAdmission?.assertActive()
                return !reporter.recovered || reporter.processIncarnation() !== null
              } catch {
                return false
              }
            }
          : undefined
      if (!orchestrationCaller) {
        assertLifecycleCallerIsNotAnotherParty(runtime, {
          from,
          fromPaneKey: paneKey,
          evidence: orchestrationCompatibilityEvidence
        })
      }
      const remoteAttachment = paneKey ? db.findActiveRemoteAttachmentForPane(paneKey) : undefined
      if (remoteAttachment && paneKey) {
        rejectFederatedExplicitTarget(params, remoteAttachment.home_run_id)
        return askRemoteRunHome({
          params: { ...params, timeoutMs },
          runtime,
          signal,
          recordMutationReceipt,
          from,
          paneKey,
          dispatchId: remoteAttachment.dispatch_id,
          taskId: remoteAttachment.task_id,
          workerState: remoteAttachment.state,
          processIncarnation: reporter.processIncarnation,
          callerCurrent
        })
      }
      const workingDispatch = db.getActiveDispatchForIdentity(from, paneKey)
      // A finished worker still asks its coordinator; the question changes nothing about its Task.
      const askingDispatch =
        workingDispatch ??
        finishedWorkerDispatch(
          db,
          {
            address: from,
            paneKey: paneKey ?? null,
            orcaSessionId: orchestrationCaller?.orcaSessionId ?? null,
            // A restart-reissued reporter proves its process by the same recovered incarnation.
            processIncarnation: () => reporter.processIncarnation() ?? undefined
          },
          { run: undefined, dispatchId: undefined, dispatch: undefined },
          'question'
        )
      if (!askingDispatch) {
        refuseFinishedRemoteWorker(db, { address: from, paneKey }, undefined)
        throw new OrchestrationError(
          'dispatch_inactive',
          'ask requires an active supervised Dispatch.'
        )
      }
      if (workingDispatch) {
        assertWorkerCanReport({
          dispatchId: workingDispatch.id,
          from,
          workerState: db.getWorkerDispatch(workingDispatch.id)?.state,
          processCurrent:
            !workingDispatch.process_incarnation ||
            db.isDispatchProcessCurrent({
              dispatchId: workingDispatch.id,
              paneKey: paneKey ?? null,
              processIncarnation: reporter.processIncarnation()
            })
        })
      }
      const options =
        params.options
          ?.split(',')
          .map((s) => s.trim())
          .filter(Boolean) ?? []
      let question = params.resume ? db.getQuestion(params.resume) : undefined
      if (params.resume) {
        // Its own question from a finished Dispatch stays resumable after a follow-up starts.
        const askedBy = question && db.getDispatchContextById(question.dispatch_id)
        if (!question || !askedBy || !isDispatchAssignee(askedBy, from, paneKey)) {
          throw new OrchestrationError(
            'question_not_found',
            `Question ${params.resume} does not belong to this active Dispatch.`
          )
        }
      } else {
        const run = db.getRun(askingDispatch.run_id)
        if (!run || run.legacy === 1) {
          throw new OrchestrationError(
            'run_not_found',
            `Run ${askingDispatch.run_id} was not found.`
          )
        }
        if (params.run && params.run !== run.id) {
          throw new OrchestrationError(
            'dispatch_run_mismatch',
            `Dispatch ${askingDispatch.id} belongs to Run ${run.id}, not ${params.run}.`
          )
        }
        const reportTo = dispatchReportMailbox(db, askingDispatch)
        if (
          params.to &&
          params.to !== `run:${run.id}` &&
          params.to !== reportTo &&
          resolveOrchestrationParty(params.to, db).address !==
            mailboxAddressOf(runCoordinatorKey(run))
        ) {
          throw new OrchestrationError(
            'dispatch_run_mismatch',
            `ask from Dispatch ${askingDispatch.id} must target its owning Run ${run.id}.`
          )
        }
        // An explicit Run or coordinator target still reaches the Run; otherwise the asker's creator.
        const to = params.to && params.to !== reportTo ? `run:${run.id}` : reportTo
        const created = db.createQuestion({
          runId: run.id,
          dispatchId: askingDispatch.id,
          askerHandle: from,
          question: params.question as string,
          options,
          to,
          boundedResponse: workerAdmission !== undefined,
          beforeCommit: workerAdmission
            ? (created) => {
                workerAdmission.assertActive()
                askedQuestionReceipt(created.message_id, recordMutationReceipt)
              }
            : undefined
        })
        question = created.question
        // No one coordinates the Run, or its chat was deleted: its worker is told at once.
        dropReaderlessRunQuestions(db, run.id, deletedCoordinatorChat(run))
        runtime.notifyMessageArrived(to, created.message.type)
      }

      const questionId = question.message_id
      // A finished worker has no turn for an answer to wake, so it waits for it here.
      if (!params.resume && params.wait === false && workingDispatch) {
        return askedQuestionReceipt(questionId, recordMutationReceipt)
      }
      return waitForQuestionAnswer({
        runtime,
        questionId,
        readQuestion: () => db.getQuestion(questionId),
        closedMessage: `Question ${questionId} closed because its Dispatch is inactive.`,
        timeoutMs,
        signal,
        recordMutationReceipt,
        callerCurrent,
        commitResponse: workerAdmission
          ? (receipt, messageId) =>
              db.consumeQuestionResponse({
                messageId,
                response: receipt,
                recordReceipt: recordMutationReceipt,
                beforeConsume: () => {
                  workerAdmission.assertActive()
                  workerAdmission.validateResponse?.(receipt)
                }
              })
          : undefined
      })
    }
  })
]
