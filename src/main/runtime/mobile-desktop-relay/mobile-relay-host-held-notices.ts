/** A notice held for the read of one row slot; `read` settles true once it published rows or a refusal. */
export type HeldNotice = { slot: string; read: () => Promise<boolean> }

/** The notice to hold for a read, or null to announce it now. */
export type RowNoticeGate = (environmentId: string, exact: boolean) => HeldNotice | null

/**
 * One watch's notices waiting on a read, per row slot: one per slot however many phones and notices
 * join it. `held` ones (a change was heard) go out even if the read fails; `again` re-queues a change
 * heard while one was held.
 */
export type PendingNotices = Map<string, { held: boolean; again: boolean }>

/** `announce` and `again` run only while the watch is still open and current. */
export function noticeAfterRead(
  open: { pending: PendingNotices; closed: boolean; watch: { current(): boolean } | null },
  { slot, read }: HeldNotice,
  held: boolean,
  announce: () => void,
  again: () => void
): void {
  const { pending } = open
  const joined = pending.get(slot)
  if (joined) {
    joined.again ||= held && joined.held
    joined.held ||= held
    return
  }
  const notice = { held, again: false }
  pending.set(slot, notice)
  void read().then((published) => {
    pending.delete(slot)
    // A closed or replaced watch takes its notices with it; its successor announces its own ready.
    if (open.closed || open.watch?.current() === false) {
      return
    }
    if (published || notice.held) {
      announce()
    }
    if (notice.again) {
      again()
    }
  })
}
