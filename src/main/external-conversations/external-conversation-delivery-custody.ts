// Which of a chat's delivery marks a turn end takes. A restored or late end of an older turn hands
// back a delivery its own rows never answered, but only one still waiting to run, and that mark
// counts again only once a running turn the delivery opened proves it.
import type { ChatNews } from './external-conversation-chat'

/** What an ended turn can read of its own rows and of the sends it may not have taken. */
export type EndedTurnReads = Pick<
  Extract<ChatNews, { kind: 'turn-ended' }>,
  'readAttribution' | 'readSends'
>

/** A delivery the chat took, when (`sentAt`), and the journal send that names it (`messageId`),
 *  only when its message is stamped with the delivery so a turn's rows can name it too. An
 *  automation run's mark has neither id. */
export type DeliveryMark = { deliveryId: string | null; sentAt: number; messageId?: string }

export class DeliveryMarks {
  // Each chat's marks: its current or next turn is a delivery's.
  private readonly live = new Map<string, DeliveryMark[]>()
  // Marks an older turn's end gave back, waiting for the turn their delivery opens.
  private readonly returned = new Map<string, DeliveryMark[]>()
  // Each chat's end still reading what it answered; a newer end, a close or a gap aborts it.
  private readonly reading = new Map<string, AbortController>()

  has(sessionId: string): boolean {
    return this.live.has(sessionId)
  }

  add(sessionId: string, mark: DeliveryMark): void {
    const marks = this.live.get(sessionId)
    if (marks) {
      marks.push(mark)
    } else {
      this.live.set(sessionId, [mark])
    }
  }

  remove(sessionId: string, mark: DeliveryMark): void {
    const left = this.live.get(sessionId)?.filter((each) => each !== mark)
    if (left?.length) {
      this.live.set(sessionId, left)
    } else {
      this.live.delete(sessionId)
    }
  }

  /** The chat's running turn was opened by `deliveryId`: a mark given back for it is live again. */
  confirm(sessionId: string, deliveryId: string): void {
    const returned = this.returned.get(sessionId)
    const mark = returned?.find((each) => each.deliveryId === deliveryId)
    if (!returned || !mark) {
      return
    }
    const left = returned.filter((each) => each !== mark)
    if (left.length) {
      this.returned.set(sessionId, left)
    } else {
      this.returned.delete(sessionId)
    }
    this.add(sessionId, mark)
  }

  /**
   * A turn that began at `turnAt` (null: unknown) ended: it takes every mark, true when it had any.
   * One sent after it began may be a later turn's; when its rows don't name it and its send still
   * waits to run, it goes back. A mark given back no turn took is gone with this end.
   */
  take(sessionId: string, turnAt: number | null, reads?: EndedTurnReads): boolean {
    this.reading.get(sessionId)?.abort()
    this.reading.delete(sessionId)
    this.returned.delete(sessionId)
    const marks = this.live.get(sessionId)
    this.live.delete(sessionId)
    const held =
      marks?.filter(
        (mark) => mark.messageId !== undefined && (turnAt === null || mark.sentAt > turnAt)
      ) ?? []
    const readAttribution = reads?.readAttribution
    const readSends = reads?.readSends
    if (held.length > 0 && readAttribution && readSends) {
      const read = new AbortController()
      this.reading.set(sessionId, read)
      void this.giveBack(sessionId, held, { readAttribution, readSends }, read).finally(() => {
        if (this.reading.get(sessionId) === read) {
          this.reading.delete(sessionId)
        }
      })
    }
    return marks !== undefined
  }

  clear(): void {
    for (const read of this.reading.values()) {
      read.abort()
    }
    this.reading.clear()
    this.live.clear()
    this.returned.clear()
  }

  private async giveBack(
    sessionId: string,
    held: DeliveryMark[],
    reads: Required<EndedTurnReads>,
    read: AbortController
  ): Promise<void> {
    const current = () => this.reading.get(sessionId) === read && !read.signal.aborted
    const { stamps } = await reads.readAttribution(read.signal).catch(() => ({ stamps: undefined }))
    if (!stamps || !current()) {
      return
    }
    const answered = new Set(stamps.map((stamp) => stamp.deliveryId))
    const unnamed = held.filter((mark) => mark.deliveryId && !answered.has(mark.deliveryId))
    if (unnamed.length === 0) {
      return
    }
    const sends = await reads
      .readSends(
        unnamed.map((mark) => mark.messageId ?? ''),
        read.signal
      )
      .catch(() => [])
    if (!current()) {
      return
    }
    // Rejected (a Stop that cancelled it before the agent took it), unknown or gone: none waits.
    const waiting = new Set(
      sends.flatMap((send) =>
        send && (send.dispatchState === 'pending' || send.dispatchState === 'accepted')
          ? [send.clientMessageId]
          : []
      )
    )
    const back = unnamed.filter((mark) => waiting.has(mark.messageId ?? ''))
    if (back.length > 0) {
      this.returned.set(sessionId, [...(this.returned.get(sessionId) ?? []), ...back])
    }
  }
}
