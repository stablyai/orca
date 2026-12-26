import type { DescribedRelayHost } from './mobile-relay-host-descriptions'

/** A notice held for the read of one row slot; `read` settles true once it published rows or a refusal. */
export type HeldNotice = { slot: string; read: (() => Promise<boolean>) | 'published' }

/** The notice to hold for a read, or null to announce it now. */
export type RowNoticeGate = (host: DescribedRelayHost, exact: boolean) => HeldNotice | null

/**
 * A held server's notices waiting on a read, per pairing and row slot: one per slot however many
 * phones and notices join it. `held` ones (a change was heard) go out even if the read fails; others
 * only if a watch still vouches for the phone's rows. `again` re-queues a change heard while one was held.
 */
export class HeldNotices {
  private readonly pending = new Map<string, { held: boolean; again: boolean }>()

  after(
    key: string,
    read: HeldNotice['read'],
    held: boolean,
    server: { vouched: () => boolean; announce: () => void; again: () => void }
  ): void {
    const joined = this.pending.get(key)
    if (joined) {
      joined.again ||= held && joined.held && read !== 'published'
      joined.held ||= held
      return
    }
    const notice = { held, again: false }
    this.pending.set(key, notice)
    void (read === 'published' ? Promise.resolve(true) : read()).then((published) => {
      // Cleared with the hold: phones that read the server later hold their own.
      if (this.pending.get(key) !== notice) {
        return
      }
      this.pending.delete(key)
      if (notice.held || (published && server.vouched())) {
        server.announce()
      }
      if (notice.again) {
        server.again()
      }
    })
  }

  clear(): void {
    this.pending.clear()
  }
}
