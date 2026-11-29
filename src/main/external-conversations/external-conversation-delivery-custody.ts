// Which of a chat's delivery marks each turn takes. An end told with a send owed behind it takes
// custody of the marks until its own rows are read, and then only the deliveries they name are its.

/** A delivery the chat took: by its id, and the journal message it wrote (`row`), the one durable
 *  name a turn's rows give it whether or not the reply outbox admitted it. An automation run's
 *  mark has neither. */
export type DeliveryMark = { deliveryId: string | null; row?: string }

/** What an owed end's own rows say it answered; null when they can't say. */
export type OwnRows = { deliveryIds: readonly string[]; rows: readonly string[] } | null

type Custody = { marks: DeliveryMark[]; settled: () => void; done: Promise<void> }

export class DeliveryMarks {
  // Each chat's marks no end has taken custody of: its current or next turn is a delivery's.
  private readonly live = new Map<string, DeliveryMark[]>()
  // Owed ends still reading their rows, oldest first, with the marks they hold.
  private readonly held = new Map<string, Custody[]>()
  // What the latest settled owed end's rows answered: a mark of theirs that lands late is theirs.
  private readonly answered = new Map<string, { ids: Set<string>; rows: Set<string> }>()

  has(sessionId: string): boolean {
    return this.live.has(sessionId)
  }

  /** A delivery that landed: an owed end still reading its rows holds it, since it may be that
   *  turn's steer; one an ended turn's rows already answered is theirs, never the next turn's. */
  add(sessionId: string, mark: DeliveryMark): void {
    const answered = this.answered.get(sessionId)
    if (
      answered &&
      ((mark.row !== undefined && answered.rows.has(mark.row)) ||
        (mark.deliveryId !== null && answered.ids.has(mark.deliveryId)))
    ) {
      return
    }
    const custody = this.held.get(sessionId)?.at(-1)
    if (custody) {
      custody.marks.push(mark)
    } else {
      this.live.set(sessionId, [...(this.live.get(sessionId) ?? []), mark])
    }
  }

  /** A mark taken back (its link failed), wherever it is held. */
  remove(sessionId: string, mark: DeliveryMark): void {
    for (const marks of [
      this.live.get(sessionId),
      ...(this.held.get(sessionId) ?? []).map((c) => c.marks)
    ]) {
      const at = marks?.indexOf(mark) ?? -1
      if (marks && at !== -1) {
        marks.splice(at, 1)
      }
    }
    if (this.live.get(sessionId)?.length === 0) {
      this.live.delete(sessionId)
    }
  }

  /** An end read in its own tick takes every live mark: true when it had any. */
  take(sessionId: string): boolean {
    return this.live.delete(sessionId)
  }

  /** Settled when every owed end still reading the chat's rows has settled. */
  settling(sessionId: string): Promise<void> | undefined {
    const held = this.held.get(sessionId)
    return held ? Promise.all(held.map((custody) => custody.done)).then(() => {}) : undefined
  }

  /**
   * An owed end takes custody of the live marks, and of each that lands while it reads its rows.
   * `settle`: those its rows name are its; each other delivery's goes back to the next turn (or the
   * next owed end still reading). Unreadable rows, or custody a reset ended, take and give back
   * nothing. `current` is false when a reset ended it first, so the caller changes nothing more.
   */
  hold(sessionId: string): (own: OwnRows) => { returned: boolean; current: boolean } {
    let settled = () => {}
    const done = new Promise<void>((resolve) => (settled = resolve))
    const custody: Custody = { marks: this.live.get(sessionId) ?? [], settled, done }
    this.live.delete(sessionId)
    this.held.set(sessionId, [...(this.held.get(sessionId) ?? []), custody])
    return (own) => {
      const held = this.held.get(sessionId) ?? []
      if (!held.includes(custody)) {
        return { returned: false, current: false }
      }
      const left = held.filter((each) => each !== custody)
      if (left.length > 0) {
        this.held.set(sessionId, left)
      } else {
        this.held.delete(sessionId)
      }
      let returned = false
      if (own) {
        const answered = { ids: new Set(own.deliveryIds), rows: new Set(own.rows) }
        this.answered.set(sessionId, answered)
        // Only a delivery its journal message names can be shown to be another turn's.
        for (const mark of custody.marks) {
          if (mark.row !== undefined && !answered.rows.has(mark.row)) {
            this.add(sessionId, mark)
            returned ||= !this.held.has(sessionId)
          }
        }
      }
      custody.settled()
      return { returned, current: true }
    }
  }

  /** A watch gap: no proof is left of whose any mark is. */
  clear(): void {
    for (const custody of [...this.held.values()].flat()) {
      custody.settled()
    }
    this.live.clear()
    this.held.clear()
    this.answered.clear()
  }
}
