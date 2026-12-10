/** Every agent exit ends its presence; only one a user chose ends its conversation and retires the
 *  pane's saved resume. A signal (a host power-off's SIGTERM, the OOM killer) or a process simply
 *  found gone keeps the resume, so the pane comes back with its conversation (#9827). */

/** A quit's hook, command mark and presence probe land within moments of each other, in any order. */
export const USER_END_PROOF_WINDOW_MS = 10_000

/** A user's end seen before its exit was recorded, waiting for that exit. */
export class UserEndedAgents {
  private readonly provenAt = new Map<string, number>()

  note(paneKeys: Iterable<string>, at: number): void {
    for (const key of paneKeys) {
      this.provenAt.set(key, at)
    }
  }

  /** Spends a fresh proof under any of the pane's keys. */
  take(paneKeys: Iterable<string>, at: number): boolean {
    let proven = false
    for (const key of paneKeys) {
      const noted = this.provenAt.get(key)
      this.provenAt.delete(key)
      proven ||= noted !== undefined && at - noted <= USER_END_PROOF_WINDOW_MS
    }
    return proven
  }
}
