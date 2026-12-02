/** A chat whose terminal was replaced (Orca and its terminals restarted) is believed agentless once its new shell has
 *  led this long: an in-place restart shows its agent well within it. */
export const REPLACED_TERMINAL_EXIT_MS = 30_000

/** When each pane's replaced terminal was first seen with only a shell in front. */
export class ReplacedChatTerminalShells {
  private readonly since = new Map<string, { ptyId: string; at: number }>()

  /** Whether `ptyId`'s shell has led long enough to call the pane's saved agent gone. */
  settled(paneKey: string, ptyId: string, now: number): boolean {
    const seen = this.since.get(paneKey)
    if (seen?.ptyId !== ptyId) {
      this.since.set(paneKey, { ptyId, at: now })
      return false
    }
    return now - seen.at >= REPLACED_TERMINAL_EXIT_MS
  }

  forget(paneKey: string): void {
    this.since.delete(paneKey)
  }
}
