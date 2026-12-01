// O(1) reverse index from Dispatch id to the bot ids whose chat tree places it, so passive
// progress updates notify only owning bots without scanning every bot or reading cold bots.
export class BotDispatchOwnerIndex {
  private readonly ownersByDispatch = new Map<string, Set<string>>()
  private readonly dispatchesByBot = new Map<string, Set<string>>()

  /** Replace the recorded Dispatch ids for one bot from its current placement map. */
  sync(botId: string, placement: ReadonlyMap<string, unknown>): void {
    const previous = this.dispatchesByBot.get(botId)
    if (previous) {
      for (const dispatchId of previous) {
        if (!placement.has(dispatchId)) {
          const owners = this.ownersByDispatch.get(dispatchId)
          owners?.delete(botId)
          if (owners?.size === 0) {
            this.ownersByDispatch.delete(dispatchId)
          }
        }
      }
    }
    if (placement.size === 0) {
      this.dispatchesByBot.delete(botId)
      return
    }
    const next = new Set<string>()
    for (const dispatchId of placement.keys()) {
      next.add(dispatchId)
      let owners = this.ownersByDispatch.get(dispatchId)
      if (!owners) {
        owners = new Set()
        this.ownersByDispatch.set(dispatchId, owners)
      }
      owners.add(botId)
    }
    this.dispatchesByBot.set(botId, next)
  }

  /** Forget all Dispatch ownership recorded for a removed bot. */
  deleteBot(botId: string): void {
    const previous = this.dispatchesByBot.get(botId)
    if (!previous) {
      return
    }
    for (const dispatchId of previous) {
      const owners = this.ownersByDispatch.get(dispatchId)
      owners?.delete(botId)
      if (owners?.size === 0) {
        this.ownersByDispatch.delete(dispatchId)
      }
    }
    this.dispatchesByBot.delete(botId)
  }

  /** O(1) lookup of bots currently placing `dispatchId`; null on a cold miss. */
  owners(dispatchId: string): string[] | null {
    const owners = this.ownersByDispatch.get(dispatchId)
    return owners && owners.size > 0 ? [...owners] : null
  }

  clear(): void {
    this.ownersByDispatch.clear()
    this.dispatchesByBot.clear()
  }
}
