import { scanAlternateScreenEnter } from '../../../../shared/notifications/long-running-command'

/** Per PTY: whether the running command entered the alternate screen (it was being driven, not awaited). */
export class AlternateScreenCommandTracker {
  private readonly entered = new Set<string>()
  // An unfinished trailing `ESC[?…` of the previous chunk, so an enable split across chunks still counts.
  private readonly carryByPtyId = new Map<string, string>()

  has(ptyId: string): boolean {
    return this.entered.has(ptyId)
  }

  note(ptyId: string, data: string): void {
    if (this.entered.has(ptyId)) {
      return
    }
    const scan = scanAlternateScreenEnter(data, this.carryByPtyId.get(ptyId))
    if (scan.entered) {
      this.entered.add(ptyId)
    }
    this.carryByPtyId.set(ptyId, scan.carry)
  }

  /** Dropped output makes the carry discontinuous; an already-flagged command stays flagged. */
  dropCarry(ptyId: string): void {
    this.carryByPtyId.delete(ptyId)
  }

  forget(ptyId: string): void {
    this.entered.delete(ptyId)
    this.carryByPtyId.delete(ptyId)
  }
}
