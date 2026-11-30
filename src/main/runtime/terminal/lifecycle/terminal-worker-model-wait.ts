import { RuntimePtyExitWorkerObservation } from './pty-exit-worker-observation'
import type { TerminalModelWait } from '../../../agent-hooks/server/server-model-wait'
import {
  claudeCompactingOnScreen,
  claudeReplyScreen,
  claudeToolRunsOnScreen,
  claudeTurnDoneOnScreen
} from '../wait/claude-model-wait-screen'
import { codexReplyScreen } from '../wait/codex-model-wait-screen'
import { rolloutStamp } from '../../../agent-hooks/server/model-wait-transcript-watch'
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
// A command's whole output can sit in one rollout row; the row before it must still be in view.
const CODEX_TAIL_BYTES = 2 * 1024 * 1024

/** A terminal worker whose hooks went quiet in model time: its screen says whether a reply is still
 *  arriving, and its transcript whether it stopped after a tool. True keeps the stopwatch running. */
export abstract class RuntimeTerminalWorkerModelWait extends RuntimePtyExitWorkerObservation {
  async observeWorkerModelWait(paneKey: string, wait: TerminalModelWait): Promise<boolean> {
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    const ptyId = handle ? this.resolveLeafForHandle(handle)?.ptyId : undefined
    if (!handle || !ptyId || !this.modelWaitTarget(handle, paneKey)) {
      return false
    }
    const codex = wait.agent === 'codex'
    // A suspended stretch's safety check: the rollout unchanged since a read found nothing needs
    // no looks, only to sleep again.
    const kept = codex ? wait.toolReturn() : undefined
    if (
      kept?.at === null &&
      kept.stamp !== undefined &&
      kept.stamp === (await rolloutStamp(wait.transcriptPath))
    ) {
      wait.suspendUntilTranscriptChanges()
      return true
    }
    const replyScreen = codex ? codexReplyScreen : claudeReplyScreen
    const grew = (before: readonly string[], later: readonly string[]) =>
      replyScreen(before) !== replyScreen(later)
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
    if (codex) {
      // A hook during the looks started a new stretch: these looks describe the old one.
      if (!wait.stillWaiting()) {
        return true
      }
      // A reply that streamed since the stretch began, and paused for these looks, is output.
      // With no screen from the stretch's start (unreadable then, or a restart), this one is it.
      const screen = codexReplyScreen(after)
      if (wait.startScreen === undefined || screen !== wait.startScreen) {
        wait.outputSeen(screen, wait.startScreen !== undefined)
        return true
      }
      return this.observeCodexModelWait(handle, paneKey, wait)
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

  /** The pane's Codex reply area, for the start of a stretch: a worker pane only. */
  readCodexModelWaitScreen(paneKey: string): string | undefined {
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    const ptyId = handle ? this.resolveLeafForHandle(handle)?.ptyId : undefined
    if (!handle || !ptyId || !this.modelWaitTarget(handle, paneKey)) {
      return undefined
    }
    const lines = this.readLiveTerminalScreenLines(ptyId)
    return lines ? codexReplyScreen(lines) : undefined
  }

  /** Codex writes no item while a reply streams, so only a tool's output left last says stuck. */
  private async observeCodexModelWait(
    handle: string,
    paneKey: string,
    wait: TerminalModelWait
  ): Promise<boolean> {
    if (!wait.stillWaiting() || !wait.transcriptPath) {
      return true
    }
    // While the rollout is unchanged since a read parsed it, that read's answer stands: no reread.
    const stamp = await rolloutStamp(wait.transcriptPath)
    const kept = wait.toolReturn()
    let at: number | null
    if (stamp !== undefined && kept?.stamp === stamp) {
      at = kept.at
    } else {
      let parsed: { at: number | null } | undefined
      at = await readClaudeToolReturnWithoutRequest({
        transcriptPath: wait.transcriptPath,
        quietMs: 0,
        stillWanted: wait.stillWaiting,
        parse: (text) => {
          parsed = { at: codexToolReturnWithoutReply(text) }
          return parsed.at
        },
        tailBytes: CODEX_TAIL_BYTES
      })
      // A read that timed out or failed proves nothing (its deadline can win the race with a
      // parse that finished): the next look reads again.
      if (parsed !== undefined && parsed.at === at && stamp !== undefined) {
        wait.setToolReturn({ at, stamp })
      }
    }
    if (!wait.stillWaiting()) {
      return true
    }
    // Output came after the tool, then nothing for ten minutes: a stall mid-reply, told as no
    // progress rather than as stuck after the tool.
    const outputAt = wait.outputSeenAt
    if (at !== null && outputAt !== undefined && at <= outputAt) {
      return (
        Date.now() - outputAt < WORKER_MODEL_WAIT_MS ||
        !this.reportTerminalModelWait(handle, paneKey, wait, null, outputAt)
      )
    }
    // Nothing to tell from a rollout read in full: nothing new until it changes or a hook comes.
    if (at === null) {
      if (stamp !== undefined && wait.toolReturn()?.stamp === stamp) {
        wait.suspendUntilTranscriptChanges()
      }
      return true
    }
    // A call with no PostToolUse (it failed) can return well after the hook that started the
    // stopwatch: a return still too recent is looked at again next time.
    if (Date.now() - at < WORKER_MODEL_WAIT_MS) {
      return true
    }
    // Told: the stretch retires. One not written (a stop asked for, a failed write) is tried again
    // next look, from the kept read.
    return !this.reportTerminalModelWait(handle, paneKey, wait, at)
  }

  private reportTerminalModelWait(
    handle: string,
    paneKey: string,
    wait: TerminalModelWait,
    toolReturnedAt: number | null,
    quietSince?: number
  ): boolean {
    // Re-read: the Dispatch may have settled while the screen and transcript were read.
    const db = this._orchestrationDb
    const target = this.modelWaitTarget(handle, paneKey)
    if (!db || !target) {
      return false
    }
    // No screen text goes into the mail: any line picked from it can be the worker's own output.
    // A stall is keyed on its tool's return, which the transcript keeps across a restart.
    return reportWorkerModelWait(
      db,
      target,
      {
        from: handle,
        kind: 'waiting',
        stretchKey:
          toolReturnedAt !== null
            ? `tool:${toolReturnedAt}`
            : quietSince !== undefined
              ? `output:${quietSince}`
              : `${wait.turnKey}:${wait.since}`,
        waitedMs: Date.now() - (toolReturnedAt ?? quietSince ?? wait.since),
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
  const known = wait.toolReturn()
  if (known !== undefined) {
    return known.at
  }
  if (!wait.transcriptPath || claudeCompactingOnScreen(screen)) {
    return null
  }
  const at = await readClaudeToolReturnWithoutRequest({
    transcriptPath: wait.transcriptPath,
    quietMs: WORKER_MODEL_WAIT_MS,
    stillWanted: wait.stillWaiting
  })
  wait.setToolReturn({ at })
  return at
}
