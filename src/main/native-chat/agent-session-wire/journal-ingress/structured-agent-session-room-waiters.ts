/** Who waits for optional room: each is called whenever admitted writes settle, until removed. */
export class StructuredAgentSessionRoomWaiters {
  private readonly waiters = new Set<() => void>()

  add = (waiter: () => void): (() => void) => {
    this.waiters.add(waiter)
    return () => this.waiters.delete(waiter)
  }

  notify(): void {
    for (const waiter of this.waiters) {
      waiter()
    }
  }

  clear(): void {
    this.waiters.clear()
  }
}

/** The bound journal's physical epoch, whether optional work fits it now, and who to wait with. */
export type OptionalRoom = {
  epoch: string
  fits: boolean
  wait: StructuredAgentSessionRoomWaiters['add']
}
