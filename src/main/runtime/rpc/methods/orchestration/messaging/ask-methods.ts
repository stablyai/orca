import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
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

function resolveNamedAskDispatch(
  db: OrchestrationDb,
  params: {
    dispatchId: string | undefined
    from: string
    paneKey: string | undefined
    orcaSessionId: string | undefined
    workingDispatch: DispatchContextRow | undefined
  }
): DispatchContextRow | undefined {
  if (params.dispatchId === undefined) {
    return undefined
  }
  const named = db.dispatches.getDispatchContextById(params.dispatchId)
  if (!named) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${params.dispatchId} was not found.`,
      { effectsApplied: false }
    )
  }
  const ownsNamed =
    isDispatchAssignee(named, params.from, params.paneKey) ||
    (params.orcaSessionId !== undefined && named.assignee_orca_session_id === params.orcaSessionId)
  if (!ownsNamed) {
    throw new OrchestrationError(
      'forbidden',
      `Dispatch ${params.dispatchId} does not belong to this worker.`,
      { effectsApplied: false }
    )
  }
  if (params.workingDispatch && params.workingDispatch.id !== named.id) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${params.dispatchId} is not the active Dispatch (${params.workingDispatch.id}) for worker ${params.from}.`,
      { effectsApplied: false }
    )
  }
  if (!params.workingDispatch) {
    const latest = db.dispatchLookup.getLatestDispatchForTerminal(params.from, params.paneKey)
    if (latest && latest.id !== named.id) {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${params.dispatchId} has been superseded by ${latest.id}.`,
        { effectsApplied: false }
      )
    }
  }
  return named
}

function assertAskDispatchMatches(
  requestedDispatchId: string | undefined,
  actualDispatchId: string,
  from: string
): void {
  if (requestedDispatchId !== undefined && requestedDispatchId !== actualDispatchId) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${requestedDispatchId} is not the active Dispatch (${actualDispatchId}) for worker ${from}.`,
      { effectsApplied: false }
    )
  }
}

function resolveAskDispatchCandidate(
  db: OrchestrationDb,
  dispatchId: string | undefined,
  resumeId: string | undefined
): string | undefined {
  return dispatchId ?? (resumeId ? db.questions.getQuestion(resumeId)?.dispatch_id : undefined)
}

function askFinishedDispatch(
  db: OrchestrationDb,
  args: {
    from: string
    paneKey: string | undefined
    orcaSessionId: OrcaSessionId | null
    processIncarnation: () => string | null
    namedDispatch: DispatchContextRow | undefined
    runId: string | undefined
  }
): DispatchContextRow | undefined {
  const routing = args.namedDispatch
    ? {
        run: args.runId ? db.runs.getRun(args.runId) : undefined,
        dispatchId: args.namedDispatch.id,
        dispatch: args.namedDispatch
      }
    : { run: undefined, dispatchId: undefined, dispatch: undefined }
  return finishedWorkerDispatch(
    db,
    {
      address: args.from,
      paneKey: args.paneKey ?? null,
      orcaSessionId: args.orcaSessionId,
      // A restart-reissued reporter proves its process by the same recovered incarnation.
      processIncarnation: () => args.processIncarnation() ?? undefined
    },
    routing,
    'question'
  )
}

export const ORCHESTRATION_ASK_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.ask',
    access: {
      kind: 'writes',
      caller: 'from',
      targets: { to: 'party', resume: 'message', run: 'run', dispatch: 'dispatch' }
    },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AskParams,
    handler: async (
      params,
      {
        runtime,
        signal,
        recordMutationReceipt,
        orchestrationCaller,
        orchestrationCompatibilityEvidence
      }
    ) => {
      // Group addresses cannot select an unambiguous first answerer.
      if (params.to && isGroupAddress(params.to)) {
        throw new OrchestrationError(
          'invalid_argument',
          'ask does not support group addresses; ask your owning run:<id>, or use send for a non-blocking fan-out within your Run.'
        )
      }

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
        sessionCaller: orchestrationCaller,
        evidence: orchestrationCompatibilityEvidence,
        candidateDispatchId: resolveAskDispatchCandidate(db, params.dispatch, params.resume)
      })
      const paneKey = reporter.paneKey ?? undefined
      // A recovered asker's stale handle names no process, so each answer take re-proves the recovery.
      const callerCurrent = reporter.recovered
        ? () => reporter.processIncarnation() !== null
        : undefined
      if (!orchestrationCaller) {
        assertLifecycleCallerIsNotAnotherParty(runtime, {
          from,
          fromPaneKey: paneKey,
          evidence: orchestrationCompatibilityEvidence
        })
      }
      const remoteAttachment = paneKey
        ? db.remoteStops.findActiveRemoteAttachmentForPane(paneKey)
        : undefined
      if (remoteAttachment && paneKey) {
        assertAskDispatchMatches(params.dispatch, remoteAttachment.dispatch_id, from)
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
      const workingDispatch = db.dispatchLookup.getActiveDispatchForIdentity(from, paneKey)
      const namedDispatch = resolveNamedAskDispatch(db, {
        dispatchId: params.dispatch,
        from,
        paneKey,
        orcaSessionId: orchestrationCaller?.orcaSessionId ?? undefined,
        workingDispatch
      })
      // A finished worker still asks its coordinator; the question changes nothing about its Task.
      const askingDispatch =
        workingDispatch ??
        askFinishedDispatch(db, {
          from,
          paneKey,
          orcaSessionId: orchestrationCaller?.orcaSessionId ?? null,
          processIncarnation: reporter.processIncarnation,
          namedDispatch,
          runId: params.run
        })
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
          workerState: db.workerDispatches.getWorkerDispatch(workingDispatch.id)?.state,
          processCurrent:
            !workingDispatch.process_incarnation ||
            db.workerStops.isDispatchProcessCurrent({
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
      let question = params.resume ? db.questions.getQuestion(params.resume) : undefined
      if (params.resume) {
        // Its own question from a finished Dispatch stays resumable after a follow-up starts.
        const askedBy = question && db.dispatches.getDispatchContextById(question.dispatch_id)
        if (
          !question ||
          !askedBy ||
          !isDispatchAssignee(askedBy, from, paneKey) ||
          (params.dispatch !== undefined && question.dispatch_id !== params.dispatch)
        ) {
          throw new OrchestrationError(
            'question_not_found',
            `Question ${params.resume} does not belong to this active Dispatch.`
          )
        }
      } else {
        const run = db.runs.getRun(askingDispatch.run_id)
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
        const created = db.questions.createQuestion({
          runId: run.id,
          dispatchId: askingDispatch.id,
          askerHandle: from,
          question: params.question as string,
          options,
          to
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
        readQuestion: () => db.questions.getQuestion(questionId),
        closedMessage: `Question ${questionId} closed because its Dispatch is inactive.`,
        timeoutMs,
        signal,
        recordMutationReceipt,
        callerCurrent
      })
    }
  })
]
