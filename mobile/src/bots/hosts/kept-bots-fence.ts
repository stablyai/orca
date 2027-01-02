// Whether this world may still use what it keeps of a paired host's bots: unpairing or revoking moves it on.
import { createListenerSet } from '#shared/collections/listener-set'

// Each paired host's generation: unpairing it moves on, so a read or write begun before is dropped.
const generations = new Map<string, number>()
// Paired hosts that definitely revoked this phone: their kept bots go until it is accepted again.
const revokedHosts = new Set<string>()
const fenceListeners = createListenerSet()
/** Each server's mention list as this world last saved it, by `keptSlot` of its row. An entry goes once another
 *  page may have saved over it, so that server's next list is compared with the phone again. */
export const savedMentionLists = new Map<string, { readonly text: string }>()

export function keptSlot(pairedHostId: string, key: string): string {
  return `${pairedHostId}\n${key}`
}

export function keptBotsGeneration(pairedHostId: string): number {
  return generations.get(pairedHostId) ?? 0
}

/** Whether the paired host definitely revoked this phone: its device copy is fenced until accepted again. */
export function keptBotsRevoked(pairedHostId: string): boolean {
  return revokedHosts.has(pairedHostId)
}

/** Whether this world may still use a paired host's kept bots begun at `generation`. */
export function keptBotsUsable(pairedHostId: string, generation: number): boolean {
  return !revokedHosts.has(pairedHostId) && keptBotsGeneration(pairedHostId) === generation
}

/** Starts a new generation: nothing held or begun before it is used again. */
export function startKeptBotsGeneration(pairedHostId: string, revoked: boolean): void {
  generations.set(pairedHostId, keptBotsGeneration(pairedHostId) + 1)
  void (revoked ? revokedHosts.add(pairedHostId) : revokedHosts.delete(pairedHostId))
}

/** Changes when a paired host's kept bots are forgotten or revoked, for screens holding copies. */
export const subscribeKeptBotsFence = fenceListeners.subscribe
export const notifyKeptBotsFence = fenceListeners.notify
