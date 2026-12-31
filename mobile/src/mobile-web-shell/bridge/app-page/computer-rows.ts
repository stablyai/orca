import type { PageDeviceStore } from '../page-storage/page-device-store'
import type { PageComputers } from './page-computers'

// A computer's own page can still be saving its last words as it slides away from over this one.
const LEAVING_PAGE_SAVES_WITHIN_MS = 1_000

/**
 * Each paired computer's rows on this phone, the ones its own pages read and write. A store stays good for the
 * page's life: a call opens that computer's bridge when no screen holds it, so a late save is never dropped.
 */
export function createComputerRows(
  computers: Pick<PageComputers, 'facts' | 'onFacts' | 'hold' | 'release' | 'storeOf' | 'openStore'>
): (hostId: string) => PageDeviceStore {
  const stores = new Map<string, PageDeviceStore>()
  const isPaired = (hostId: string): boolean =>
    computers.facts().computers?.some(({ id }) => id === hostId) !== false

  async function onStore<T>(
    hostId: string,
    call: (store: PageDeviceStore) => Promise<T>,
    unavailable: T
  ): Promise<T> {
    if (!isPaired(hostId)) {
      return unavailable
    }
    computers.hold(hostId)
    try {
      const store = await computers.openStore(hostId)
      return store === null ? unavailable : await call(store)
    } finally {
      computers.release(hostId)
    }
  }

  return (hostId) => {
    const existing = stores.get(hostId)
    if (existing) {
      return existing
    }
    const store: PageDeviceStore = {
      // Every app that opens this page grants it, so only its bridge can say otherwise.
      available: () => computers.storeOf(hostId)?.available() ?? true,
      startEarlyWrite: (key, write) => computers.storeOf(hostId)?.startEarlyWrite?.(key, write),
      read: async (table, keys, signal) => {
        const read = () =>
          onStore(hostId, (open) => open.read(table, keys, signal), { status: 'unavailable' })
        const first = await read()
        // The app starts a computer's bridge over as it first connects, which fails what was on its way.
        return first.status === 'ok' || signal?.aborted ? first : read()
      },
      write: (table, ops, signal) =>
        onStore(hostId, (open) => open.write(table, ops, signal), {
          written: false,
          refusal: 'unavailable'
        }),
      followOtherPages: (listener) => {
        let covered = !computers.facts().focused
        // With no bridge open nothing of that computer is drawn, and the next screen reads its rows anyway.
        const tellSaved = (): void => {
          if (computers.storeOf(hostId) !== null) {
            listener(false)
          }
        }
        let again: ReturnType<typeof setTimeout> | undefined
        const stop = computers.onFacts(({ focused }) => {
          if (focused !== covered) {
            return
          }
          covered = !focused
          clearTimeout(again)
          if (covered) {
            listener(true)
          } else {
            tellSaved()
            again = setTimeout(tellSaved, LEAVING_PAGE_SAVES_WITHIN_MS)
          }
        })
        return () => {
          clearTimeout(again)
          stop()
        }
      }
    }
    stores.set(hostId, store)
    return store
  }
}
