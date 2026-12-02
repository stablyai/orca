import { RuntimePtyExitWorkerObservation } from './pty-exit-worker-observation'
import type { TerminalModelWait } from '../../../agent-hooks/server/server-model-wait'
import {
  claudeCompactingOnScreen,
  claudeReplyScreen,
  claudeToolRunsOnScreen,
  claudeTurnDoneOnScreen
} from '../wait/claude-model-wait-screen'
import { readClaudeToolReturnWithoutRequest } from '../../../claude/transcripts/claude-tool-return-without-request'
import {
  reportWorkerModelWait,
  WORKER_QUIET_TOOL_WAIT_MS,
  WORKER_MODEL_WAIT_MS
} from '../../orchestration/workers/turn-stops/worker-model-wait-report'
import {
  clearWorkerModelWaitStall,
  readWorkerModelWaitStall
} from '../../orchestration/workers/turn-stops/worker-model-wait-stalls'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch
} from '../../orchestration/workers/turn-stops/worker-turn-stop-report'

// Claude draws a streaming reply a line at a time: a slow stream (rig: about 3 tokens a second)
// drew no new line within 4 s, so the second look waits long enough for one.
const SCREEN_RECHECK_MS = 20_000

/** A terminal Claude worker whose hooks went quiet in model time: its screen says whether a reply is
 *  still arriving. True keeps the stopwatch running. */
export abstract class RuntimeTerminalWorkerModelWait extends RuntimePtyExitWorkerObservation {
  private stallScreenBaselines?: Map<string, string>

  async observeWorkerModelWait(paneKey: string, wait: TerminalModelWait): Promise<boolean> {
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    const ptyId = handle ? this.resolveLeafForHandle(handle)?.ptyId : undefined
    if (!handle || !ptyId || !this.modelWaitTarget(handle, paneKey)) {
      return false
    }
    // Streaming only if both looks saw the reply grow: one redraw (Claude restarting a stalled
    // request redraws its status) changes the screen once, a reply keeps changing it.
    const looks: (readonly string[] | null)[] = [this.readLiveTerminalLogicalScreenLines(ptyId)]
    for (let look = 1; look < 3; look++) {
      await new Promise((resolve) => setTimeout(resolve, SCREEN_RECHECK_MS))
      looks.push(this.readLiveTerminalLogicalScreenLines(ptyId))
    }
    const [first, middle, after] = looks
    // An unreadable screen (a pending hydration) proves nothing either way: look again next time.
    if (!first || !middle || !after) {
      return true
    }
    if (grew(first, middle) && grew(middle, after)) {
      this.clearObservedTerminalStall(handle, paneKey, wait)
      return true
    }
    // A hook during the look (a tool call that just arrived) restarted the stopwatch, and a turn
    // Claude shows as done waits on nothing.
    if (!wait.stillWaiting()) {
      return true
    }
    if (claudeTurnDoneOnScreen(after, { logical: true })) {
      this.clearObservedTerminalStall(handle, paneKey, wait)
      return true
    }
    const toolQuiet = wait.toolMaybeOpen && claudeToolRunsOnScreen(after)
    if (toolQuiet && Date.now() - (wait.quietFrom ?? wait.since) < WORKER_QUIET_TOOL_WAIT_MS) {
      return true
    }
    const currentTarget = this.modelWaitTarget(handle, paneKey)
    if (!currentTarget) {
      return true
    }
    const currentDispatchId = workerTurnStopDispatchId(currentTarget)
    // In mail and still shown: nothing to read or send until the stretch or its stall changes.
    if (
      toolQuiet &&
      wait.quietReported &&
      readWorkerModelWaitStall(currentDispatchId) !== undefined
    ) {
      return true
    }
    const baseline = this.stallScreenBaselines?.get(currentDispatchId)
    if (
      baseline !== undefined &&
      readWorkerModelWaitStall(currentDispatchId) !== undefined &&
      changedFromBaseline(baseline, first, middle, after)
    ) {
      this.clearObservedTerminalStall(handle, paneKey, wait)
      return true
    }
    const toolReturnedAt = await toolReturnWithoutRequest(wait, after)
    // A hook during the read restarted the stopwatch: this stretch is over.
    if (wait.stillWaiting()) {
      const target = this.modelWaitTarget(handle, paneKey)
      if (!target) {
        return true
      }
      const dispatchId = workerTurnStopDispatchId(target)
      const recordStall = readWorkerModelWaitStall(dispatchId) === undefined
      const reported = this.reportTerminalModelWait(
        handle,
        target,
        wait,
        toolReturnedAt,
        toolQuiet,
        recordStall,
        normalizedReplyContent(after)
      )
      if (reported && toolQuiet) {
        wait.onQuietReported?.()
      }
    }
    return true
  }

  private clearObservedTerminalStall(
    handle: string,
    paneKey: string,
    wait: TerminalModelWait
  ): void {
    wait.toolSeenRunning()
    const target = this.modelWaitTarget(handle, paneKey)
    if (target) {
      const dispatchId = workerTurnStopDispatchId(target)
      this.stallScreenBaselines?.delete(dispatchId)
      clearWorkerModelWaitStall(dispatchId)
    }
  }

  private reportTerminalModelWait(
    handle: string,
    target: WorkerTurnStopDispatch,
    wait: TerminalModelWait,
    toolReturnedAt: number | null,
    toolQuiet: boolean,
    recordStall: boolean,
    screenBaseline: string
  ): boolean {
    // Re-read: the Dispatch may have settled while the screen and transcript were read.
    const db = this._orchestrationDb
    if (!db) {
      return false
    }
    const dispatchId = workerTurnStopDispatchId(target)
    // No screen text goes into the mail: any line picked from it can be the worker's own output.
    return reportWorkerModelWait(
      db,
      target,
      {
        from: handle,
        kind: toolQuiet ? 'tool-quiet' : 'waiting',
        stretchKey: `${wait.turnKey}:${wait.since}`,
        waitedMs: toolQuiet
          ? Math.max(Date.now() - (wait.quietFrom ?? wait.since), WORKER_QUIET_TOOL_WAIT_MS)
          : Date.now() - wait.since,
        ...(toolQuiet ? { toolName: 'tool' } : {}),
        ...(toolReturnedAt !== null ? { toolReturnedAt } : {}),
        ...(recordStall
          ? {
              onStallRecorded: (clear: () => void) => {
                const baselines = (this.stallScreenBaselines ??= new Map())
                baselines.set(dispatchId, screenBaseline)
                wait.onCleared?.(() => {
                  if (baselines.get(dispatchId) === screenBaseline) {
                    baselines.delete(dispatchId)
                  }
                  clear()
                })
              }
            }
          : {})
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
  if (!wait.transcriptPath || claudeCompactingOnScreen(screen) || !wait.firstTranscriptLook()) {
    return null
  }
  return readClaudeToolReturnWithoutRequest({
    transcriptPath: wait.transcriptPath,
    quietMs: WORKER_MODEL_WAIT_MS,
    stillWanted: wait.stillWaiting
  })
}

function normalizedReplyContent(lines: readonly string[]): string {
  return claudeReplyScreen(lines).replace(/\s+/g, '')
}

function sameReplyContent(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  // Narrowing a full pane can push older rows past the top of the window, leaving the exact same
  // bottom suffix; genuine new output appends at the bottom and changes it.
  return a.length > 0 && b.length > 0 && (a.endsWith(b) || b.endsWith(a))
}

function grew(before: readonly string[], after: readonly string[]): boolean {
  return !sameReplyContent(normalizedReplyContent(before), normalizedReplyContent(after))
}

function changedFromBaseline(
  baseline: string,
  first: readonly string[],
  middle: readonly string[],
  after: readonly string[]
): boolean {
  return (
    !sameReplyContent(baseline, normalizedReplyContent(first)) ||
    !sameReplyContent(baseline, normalizedReplyContent(middle)) ||
    !sameReplyContent(baseline, normalizedReplyContent(after))
  )
}
