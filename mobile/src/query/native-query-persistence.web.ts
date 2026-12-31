import type { QueryClient } from '@tanstack/react-query'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { askAppFor } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { PageDeviceStoreRead } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { storeReadResultSchema } from '../mobile-web-shell/bridge/native-capabilities/bridge-store-verb'
import {
  createHostQueryPersistence,
  hostQueryPersistenceOf,
  type HostQueryPersistence
} from './host-query-persistence'
import { hostScopeKey } from './host-query-key'

const kept = new WeakMap<QueryClient, Set<string>>()

function flushOnHide(queryClient: QueryClient): Set<string> {
  const held = kept.get(queryClient)
  if (held) {
    return held
  }
  const hosts = new Set<string>()
  kept.set(queryClient, hosts)
  const flush = (): void =>
    hosts.forEach((hostId) => void hostQueryPersistenceOf(queryClient, hostId)?.flush())
  // The shell finishes a write it was handed, so hiding is the last moment that needs one.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flush()
    }
  })
  window.addEventListener('pagehide', flush)
  return hosts
}

/** For a computer no screen has a bridge to: opening one would connect to it only to read the phone's own rows. */
async function readThroughApp(
  hostId: string,
  keys: readonly string[]
): Promise<PageDeviceStoreRead> {
  const reply = storeReadResultSchema.safeParse(
    await askAppFor({ action: 'read-stored-rows', hostId, keys: [...keys] }).catch(() => null)
  ).data
  return reply && 'values' in reply && reply.deferred.length === 0
    ? { status: 'ok', values: reply.values }
    : { status: 'unavailable' }
}

/** An app page keeps each computer's data in that computer's own rows, through its own bridge. */
export function keepNativeHostQueries(
  queryClient: QueryClient,
  hostId: string
): HostQueryPersistence | null {
  const computers = readPageComputers()
  if (computers === null) {
    return null
  }
  const existing = hostQueryPersistenceOf(queryClient, hostId)
  if (existing) {
    return existing
  }
  const hosts = flushOnHide(queryClient)
  hosts.add(hostId)
  return createHostQueryPersistence(queryClient, {
    hostId,
    read: async (keys) =>
      (await computers.openStore(hostId))?.read('cache', keys) ?? readThroughApp(hostId, keys),
    write: async (ops) => {
      const store = hosts.has(hostId) ? computers.storeOf(hostId) : null
      return { written: store !== null && (await store.write('cache', ops)).written }
    }
  })
}

export function nativeQueryStoreReady(): Promise<boolean> {
  return Promise.resolve(readPageComputers() !== null)
}

export function forgetNativeHostQueries(queryClient: QueryClient, hostId: string): void {
  kept.get(queryClient)?.delete(hostId)
  queryClient.removeQueries({ queryKey: hostScopeKey(hostId) })
  hostQueryPersistenceOf(queryClient, hostId)?.stop()
}
