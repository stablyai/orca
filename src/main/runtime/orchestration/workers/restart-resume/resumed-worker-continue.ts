// A resumed worker its restart cut mid-turn is asked, once, to go on with what it was doing.

import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_TERMINAL_RESTART_CONTINUATION_MESSAGE
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { noteQuestionEdge } from '../../db/messages/question-edges'
import { isWorkerRestartResumeOpen } from '../../db/worker-dispatch/worker-restart-resume'
import type { TerminalWorkerRestartResumeDeps } from './restart-resume-holds'

/** How long a resumed worker cut mid-turn has to take its continue prompt. */
const RESTART_CONTINUE_BUDGET_MS = 60_000
const RESTART_CONTINUE_RETRY_MS = 2_000

type ResumedWorker = {
  dispatchId: string
  handle: string
  paneKey: string
  agent: TuiAgent
  /** Its composer was seen up already, so the prompt goes now. */
  agentReady: boolean
  /** True when the worker's terminal was lost across an Orca restart rather than within this run. */
  orcaRestarted: boolean
  /** The worker has its prompt. */
  onSubmitted: () => void
}

/** Sends the continue prompt; a worker that does not take it is reported resting, so mail continues it. */
export async function continueResumedWorker(
  deps: Pick<
    TerminalWorkerRestartResumeDeps,
    | 'getDb'
    | 'waitForAgentReady'
    | 'sendPrompt'
    | 'reportResting'
    | 'reportContinueWithheld'
    | 'setTimer'
  >,
  worker: ResumedWorker
): Promise<void> {
  try {
    const sent = await continueWhenReady(deps, worker)
    if (typeof sent === 'object') {
      // Enter would answer a dialog or submit someone's typing: the coordinator is told to clear it.
      await deps.reportContinueWithheld(worker.dispatchId, worker.handle, sent.withheldFor)
      return
    }
    if (!sent) {
      throw new Error('restart_resume_continue_not_taken')
    }
    if (sent === 'unobserved') {
      // No turn may follow whose end would decide a question held for this worker.
      noteQuestionEdge({ kind: 'dispatch', id: worker.dispatchId })
    }
  } catch (error) {
    console.warn('[orchestration] continuing a resumed terminal worker failed', {
      dispatchId: worker.dispatchId,
      error
    })
    // Its agent is alive in the rebound terminal: the coordinator hears it rests, and mail continues it.
    await deps.reportResting(worker.paneKey).catch(() => undefined)
    noteQuestionEdge({ kind: 'dispatch', id: worker.dispatchId })
  }
}

/** A pane started again in place takes input only once its new process is attached and its agent up. */
async function continueWhenReady(
  deps: Parameters<typeof continueResumedWorker>[0],
  { dispatchId, handle, agent, agentReady, orcaRestarted, onSubmitted }: ResumedWorker
): ReturnType<typeof deps.sendPrompt> {
  const deadline = Date.now() + RESTART_CONTINUE_BUDGET_MS
  while (!agentReady && !(await deps.waitForAgentReady(handle, agent))) {
    if (Date.now() >= deadline) {
      throw new Error('restart_resume_agent_not_ready')
    }
    await new Promise<void>((resolve) => deps.setTimer(resolve, RESTART_CONTINUE_RETRY_MS))
  }
  const db = deps.getDb()
  // Stopped during the wait: the stop owns the outcome, and the agent is not asked to go on.
  if (!db || !isWorkerRestartResumeOpen(db, dispatchId)) {
    return true
  }
  // Sent once, even when it fails: a send can fail after writing, and a second paste could stack
  // a duplicate turn or double the composer text.
  return deps.sendPrompt(
    handle,
    orcaRestarted
      ? AGENT_SESSION_RESTART_CONTINUATION_MESSAGE
      : AGENT_SESSION_TERMINAL_RESTART_CONTINUATION_MESSAGE,
    `${dispatchId}:restart-continue`,
    onSubmitted
  )
}
