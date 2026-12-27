import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { TerminalModelWait } from '../turns/terminal-model-waits'

/** What the terminal lifecycle answers about the panes it owns. */
export type TerminalPaneLifecycle = {
  /** Answers the record that was saved when the agent quit. */
  retireSavedRecord?(paneKey: string, exitedAt: number): SleepingAgentSessionRecord | undefined
  readSavedRecord?(paneKey: string): SleepingAgentSessionRecord | undefined
  /** True where the host proves the shell alone; null where it cannot tell (remote). */
  confirmProcessExit?(paneKey: string, agent: string): Promise<boolean | null>
  /** The host's word that the pane's shell holds its PTY alone, whatever launch it ran; null
   *  where the host gives none (remote, Windows), so a command mark stands as on main. */
  confirmShellAlone?(paneKey: string, agent?: string): Promise<boolean | null>
  /** The command line of the agent in the pane's foreground; null where the host can't read it. */
  readForegroundCommandLine?(paneKey: string, agent: string): Promise<string | null>
  /** The pane's agent ended, proven: its process gone, its shell alone, or its own end hook. */
  agentExited?(paneKey: string): void
  /** Claude waited on its model this long with no hook; true keeps the stopwatch running. */
  modelWaitElapsed?(paneKey: string, wait: TerminalModelWait): Promise<boolean>
  ownsProcess(paneKey: string, ptyId: string, incarnationId?: string): boolean
  isStopping(paneKey: string): boolean
  isReversibleStop(ptyId: string, incarnationId?: string): boolean
  /** The launch token of the Orca launch currently held in this pane, if any. */
  heldLaunchToken?(paneKey: string): string | undefined
  isPlaced(row: EnrichedAgentHookEventPayload): boolean | undefined
}

/** The terminal lifecycle, once it has started; before that a pane is neither stopping nor placed. */
export class TerminalPaneHost {
  private attached: TerminalPaneLifecycle | null = null

  attach(lifecycle: TerminalPaneLifecycle): void {
    this.attached = lifecycle
  }

  get lifecycle(): TerminalPaneLifecycle | null {
    return this.attached
  }

  isStopping(paneKey: string): boolean {
    return this.attached?.isStopping(paneKey) === true
  }

  heldLaunchToken(paneKey: string): string | undefined {
    return this.attached?.heldLaunchToken?.(paneKey)
  }

  /** An idle agent's row outlives the TTL while its pane is placed; until placement is readable,
   *  the prune after binding decides. */
  keepsRow(row: EnrichedAgentHookEventPayload): boolean {
    return !this.attached || (this.attached.isPlaced(row) ?? !!row.paneSleep)
  }
}
