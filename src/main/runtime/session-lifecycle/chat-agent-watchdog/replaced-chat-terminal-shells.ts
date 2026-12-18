import type { ChatAgentWatchdogPane } from './chat-agent-watchdog-types'

/** A chat whose terminal was replaced (Orca and its terminals restarted) is believed agentless once its new shell has
 *  led this long: an in-place restart shows its agent well within it. */
export const REPLACED_TERMINAL_EXIT_MS = 30_000
/** The same for a terminal that holds a launch of its own (an account switch or restore): ample time to start it, and
 *  a launch that died at once is still found. */
export const REPLACED_TERMINAL_HELD_LAUNCH_EXIT_MS = 120_000

/** When each pane's replaced terminal was first seen with only a shell in front. */
export class ReplacedChatTerminalShells {
  private readonly since = new Map<string, { ptyId: string; at: number }>()

  /** Whether `ptyId`'s shell has led long enough to call the pane's saved agent gone. */
  settled(
    pane: Pick<ChatAgentWatchdogPane, 'paneKey' | 'ptyId' | 'launchConfig'>,
    now: number
  ): boolean {
    const { paneKey, ptyId } = pane
    const holdsLaunch = pane.launchConfig !== undefined
    const seen = this.since.get(paneKey)
    if (seen?.ptyId !== ptyId) {
      this.since.set(paneKey, { ptyId, at: now })
      return false
    }
    return (
      now - seen.at >=
      (holdsLaunch ? REPLACED_TERMINAL_HELD_LAUNCH_EXIT_MS : REPLACED_TERMINAL_EXIT_MS)
    )
  }

  forget(paneKey: string): void {
    this.since.delete(paneKey)
  }
}
