/**
 * Ref-counted membership of chats currently in `relaySpawn` preparation, keyed strictly by real
 * `chatKey` (and optional `clientId` for disconnect cancellation). Never invents synthetic relay
 * rows or fake relay IDs.
 */
export type PendingSpawnReservation = {
  readonly chatKey: string
  readonly clientId: string | undefined
  cancelled: boolean
  released: boolean
}

export class ProviderRelayPendingSpawns {
  private readonly countsByChat = new Map<string, number>()
  private readonly byClient = new Map<string, Set<PendingSpawnReservation>>()
  private readonly all = new Set<PendingSpawnReservation>()

  get size(): number {
    return this.all.size
  }

  reserve(chatKey: string, clientId?: string): PendingSpawnReservation {
    const reservation: PendingSpawnReservation = {
      chatKey,
      clientId,
      cancelled: false,
      released: false
    }
    this.all.add(reservation)
    this.countsByChat.set(chatKey, (this.countsByChat.get(chatKey) ?? 0) + 1)
    if (clientId !== undefined) {
      let set = this.byClient.get(clientId)
      if (!set) {
        set = new Set<PendingSpawnReservation>()
        this.byClient.set(clientId, set)
      }
      set.add(reservation)
    }
    return reservation
  }

  release(reservation: PendingSpawnReservation): void {
    if (reservation.released) {
      return
    }
    reservation.released = true
    this.all.delete(reservation)
    const count = (this.countsByChat.get(reservation.chatKey) ?? 0) - 1
    if (count > 0) {
      this.countsByChat.set(reservation.chatKey, count)
    } else {
      this.countsByChat.delete(reservation.chatKey)
    }
    if (reservation.clientId !== undefined) {
      const set = this.byClient.get(reservation.clientId)
      if (set) {
        set.delete(reservation)
        if (set.size === 0) {
          this.byClient.delete(reservation.clientId)
        }
      }
    }
  }

  cancelForClient(clientId: string): void {
    const set = this.byClient.get(clientId)
    if (!set) {
      return
    }
    for (const reservation of set) {
      reservation.cancelled = true
      this.release(reservation)
    }
  }

  has(chatKey: string): boolean {
    return (this.countsByChat.get(chatKey) ?? 0) > 0
  }

  /** Unique requested chatKeys that currently have an active prepare() reservation. */
  reservedIn(chatKeys: readonly string[]): string[] {
    if (this.countsByChat.size === 0 || chatKeys.length === 0) {
      return []
    }
    const seen = new Set<string>()
    const result: string[] = []
    for (const chatKey of chatKeys) {
      if (!seen.has(chatKey) && this.countsByChat.has(chatKey)) {
        seen.add(chatKey)
        result.push(chatKey)
      }
    }
    return result
  }

  clear(): void {
    for (const reservation of this.all) {
      reservation.cancelled = true
      reservation.released = true
    }
    this.all.clear()
    this.countsByChat.clear()
    this.byClient.clear()
  }
}
