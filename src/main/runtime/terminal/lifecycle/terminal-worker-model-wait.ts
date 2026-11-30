import { RuntimePtyExitWorkerObservation } from './pty-exit-worker-observation'
import type { TerminalModelWait } from '../../../agent-hooks/server/server-model-wait'
import {
  claudeCompactingOnScreen,
  claudeReplyScreen,
  claudeToolRunsOnScreen,
  claudeTurnDoneOnScreen
} from '../wait/claude-model-wait-screen'
import { readClaudeToolReturnWithoutRequest } from '../../../claude/transcripts/claude-tool-return-without-request'
import { codexToolReturnWithoutReply } from '../../../codex/history/rollouts/codex-tool-return-without-reply'
import {
  reportWorkerModelWait,
  WORKER_MODEL_WAIT_MS
} from '../../orchestration/workers/turn-stops/worker-model-wait-report'
import type { WorkerTurnStopDispatch } from '../../orchestration/workers/turn-stops/worker-turn-stop-report'

// Claude draws a streaming reply a line at a time: a slow stream (rig: about 3 tokens a second)
// drew no new line within 4 s, so the second look waits long enough for one.
const SCREEN_RECHECK_MS = 20_000
const CODEX_OUTPUT_AFTER_HOOK_MS = 60_000

/** A terminal worker whose hooks went quiet in model time: Claude's screen, or Codex's rollout, says
 *  whether a reply is still arriving. True keeps the stopwatch running. */
export abstract class RuntimeTerminalWorkerModelWait extends RuntimePtyExitWorkerObservation {
  async observeWorkerModelWait(paneKey: string, wait: TerminalModelWait): Promise<boolean> {
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    const ptyId = handle ? this.resolveLeafForHandle(handle)?.ptyId : undefined
    if (!handle || !ptyId || !this.modelWaitTarget(handle, paneKey)) {
      return false
    }
    if (wait.agent === 'codex') {
      // Codex writes no item while a reply streams, so only a tool's output left last says stuck.
      const toolReturnedAt = await toolReturnWithoutRequest(wait, [])
      if (toolReturnedAt !== null && wait.stillWaiting()) {
        this.reportTerminalModelWait(handle, paneKey, wait, toolReturnedAt)
      }
      return true
    }
    // Streaming only if both looks saw the reply grow: one redraw (Claude restarting a stalled
    // request redraws its status) changes the screen once, a reply keeps changing it.
    const looks: (readonly string[] | null)[] = [this.readLiveTerminalScreenLines(ptyId)]
    for (let look = 1; look < 3; look++) {
      await new Promise((resolve) => setTimeout(resolve, SCREEN_RECHECK_MS))
      looks.push(this.readLiveTerminalScreenLines(ptyId))
    }
    const [first, middle, after] = looks
    // An unreadable screen (a pending hydration) proves nothing either way: look again next time.
    if (!first || !middle || !after || (grew(first, middle) && grew(middle, after))) {
      return true
    }
    // A hook during the look (a tool call that just arrived) restarted the stopwatch, and a turn
    // Claude shows as done waits on nothing.
    if (!wait.stillWaiting() || claudeTurnDoneOnScreen(after)) {
      return true
    }
    if (wait.toolMaybeOpen && claudeToolRunsOnScreen(after)) {
      wait.toolSeenRunning()
      return true
    }
    const toolReturnedAt = await toolReturnWithoutRequest(wait, after)
    // A hook during the read restarted the stopwatch: this stretch is over.
    if (wait.stillWaiting()) {
      this.reportTerminalModelWait(handle, paneKey, wait, toolReturnedAt)
    }
    return true
  }

  private reportTerminalModelWait(
    handle: string,
    paneKey: string,
    wait: TerminalModelWait,
    toolReturnedAt: number | null
  ): void {
    // Re-read: the Dispatch may have settled while the screen and transcript were read.
    const db = this._orchestrationDb
    const target = this.modelWaitTarget(handle, paneKey)
    if (!db || !target) {
      return
    }
    // No screen text goes into the mail: any line picked from it can be the worker's own output.
    // A stall is keyed on its tool's return, which the transcript keeps across a restart.
    reportWorkerModelWait(
      db,
      target,
      {
        from: handle,
        kind: 'waiting',
        stretchKey:
          toolReturnedAt !== null ? `tool:${toolReturnedAt}` : `${wait.turnKey}:${wait.since}`,
        waitedMs: Date.now() - (toolReturnedAt ?? wait.since),
        ...(toolReturnedAt !== null ? { toolReturnedAt } : {})
      },
      this.workerTurnStopReportDeps
    )
  }

  /** The pane's open Dispatch, local or at its Run home; a start still deciding reports itself. */
  private modelWaitTarget(handle: string, paneKey: string): WorkerTurnStopDispatch | null {
    const db = this._orchestrationDb
    const dispatch = db?.getActiveDispatchForTerminal(handle, paneKey)
    if (db && dispatch) {
      const state = db.getWorkerDispatch(dispatch.id)?.state
      return state === 'starting' || state === 'start_unknown' ? null : { kind: 'local', dispatch }
    }
    const attachment = db?.findActiveRemoteAttachmentForPane(paneKey)
    return attachment && attachment.state !== 'starting' && attachment.state !== 'start_unknown'
      ? { kind: 'remote', attachment }
      : null
  }
}

/** When the last tool returned, only if the transcript shows no request since, for the whole wait. */
async function toolReturnWithoutRequest(
  wait: TerminalModelWait,
  screen: readonly string[]
): Promise<number | null> {
  const known = wait.agent === 'codex' ? undefined : wait.toolReturn()
  if (known !== undefined) {
    return known
  }
  if (!wait.transcriptPath || claudeCompactingOnScreen(screen)) {
    return null
  }
  const codex = wait.agent === 'codex'
  const at = await readClaudeToolReturnWithoutRequest({
    transcriptPath: wait.transcriptPath,
    // Codex writes a tool's output just after its PostToolUse hook started the stopwatch.
    quietMs: codex ? WORKER_MODEL_WAIT_MS - CODEX_OUTPUT_AFTER_HOOK_MS : WORKER_MODEL_WAIT_MS,
    stillWanted: wait.stillWaiting,
    ...(codex ? { parse: codexToolReturnWithoutReply } : {})
  })
  // Codex is read on every look: a reply its hooks don't report may have come since.
  if (!codex) {
    wait.setToolReturn(at)
  }
  return at
}

function grew(before: readonly string[], after: readonly string[]): boolean {
  return claudeReplyScreen(before) !== claudeReplyScreen(after)
}
