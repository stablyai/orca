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
  /** Bounded per environment; a read past the bound is answered from the server's rows instead. */
  private readonly byInstance = new Map<string, string>()
  private static readonly LIMIT = 512

  /**
   * Records every row of one environment's last read, replacing what an earlier read noted: an
   * instance the read no longer lists is dropped, so a vanished workspace cannot keep routing
   * writes to a replacement checkout. Rows without an instance id are skipped.
   *
   * The bound is per environment: a single read larger than {@link PairedWorktreeIndex.LIMIT}
   * keeps its first mappings and leaves the rest uncached, for the caller to find in the server's
   * rows directly. Reaching the bound never drops what earlier writes or other environments hold.
   */
  note(environmentId: string, fence: string, rows: readonly MobileRelayServerWorktreeRow[]): void {
    const environmentPrefix = `${environmentId}\0`
    for (const key of this.byInstance.keys()) {
      if (key.startsWith(environmentPrefix)) {
        this.byInstance.delete(key)
      }
    }
    let retained = 0
    for (const row of rows) {
      if (retained >= PairedWorktreeIndex.LIMIT) {
        break
      }
      const instanceId = row.worktreeInstanceId
      const worktreeId = row.worktreeId
      if (typeof instanceId === 'string' && instanceId && typeof worktreeId === 'string') {
        this.byInstance.set(`${environmentPrefix}${fence}\0${instanceId}`, worktreeId)
        retained += 1
      }
    }
  }

  /** Null until a row read under this pairing has seen this instance; never guessed. */
  find(environmentId: string, fence: string, instanceId: string): string | null {
    return this.byInstance.get(`${environmentId}\0${fence}\0${instanceId}`) ?? null
  }
}
