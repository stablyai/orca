import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'

/**
 * The paired-server row an instance id names, as the desktop last read it. Rows arrive with
 * `worktreeInstanceId`; the client-side identity built from it cannot be sent back to the server
 * (its own identity names the host `local`), so the raw worktree id is the forwarding selector
 * (plan DP-20261129-09 F-23).
 *
 * Entries are keyed by the pairing fence they were read under: a row read before a re-pair names
 * the old server's checkout, and forwarding to it would address the wrong workspace.
 */
export class PairedWorktreeIndex {
  /** Bounded like the context-miss map beside it; a full index just starts over. */
  private readonly byInstance = new Map<string, string>()
  private static readonly LIMIT = 512

  /**
   * Records every row of one environment's last read, replacing what an earlier read noted: an
   * instance the read no longer lists is dropped, so a vanished workspace cannot keep routing
   * writes to a replacement checkout. Rows without an instance id are skipped.
   */
  note(environmentId: string, fence: string, rows: readonly MobileRelayServerWorktreeRow[]): void {
    const environmentPrefix = `${environmentId}\0`
    for (const key of this.byInstance.keys()) {
      if (key.startsWith(environmentPrefix)) {
        this.byInstance.delete(key)
      }
    }
    for (const row of rows) {
      const instanceId = row.worktreeInstanceId
      const worktreeId = row.worktreeId
      if (typeof instanceId === 'string' && instanceId && typeof worktreeId === 'string') {
        // Checked per write, not once before the loop: one read may carry more rows than the index
        // holds, and a single check would let that whole batch through.
        if (this.byInstance.size >= PairedWorktreeIndex.LIMIT) {
          this.byInstance.clear()
        }
        this.byInstance.set(`${environmentPrefix}${fence}\0${instanceId}`, worktreeId)
      }
    }
  }

  /** Null until a row read under this pairing has seen this instance; never guessed. */
  find(environmentId: string, fence: string, instanceId: string): string | null {
    return this.byInstance.get(`${environmentId}\0${fence}\0${instanceId}`) ?? null
  }
}
