import AsyncStorage from '@react-native-async-storage/async-storage'
import { decodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import { durableDraftRowKey } from '../drafts/durable-draft-rows'
import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { persistMirroredReadBack } from '../storage/mirrored-storage-keys'
import {
  encodeClosedBotGroupThreadsDeviceValue,
  parseClosedBotGroupThreads,
  parseClosedBotGroupThreadsDeviceValue,
  serializeClosedBotGroupThreads,
  type ClosedBotGroupThreadsRecord
} from './closed-bot-group-threads-codec'

export type ClosedBotGroupThreadsReadResult =
  | {
      readonly ok: true
      readonly record: ClosedBotGroupThreadsRecord
      readonly refresh?: boolean
      readonly hasStoredRow?: boolean
    }
  | { readonly ok: false }

export type ClosedBotGroupThreadsWriteOptions = { readonly deletingGroup?: boolean }

export type ClosedBotGroupThreadsBackend = {
  read: (key: string) => Promise<ClosedBotGroupThreadsReadResult>
  write: (
    key: string,
    record: ClosedBotGroupThreadsRecord,
    activeScope: string,
    options?: ClosedBotGroupThreadsWriteOptions
  ) => Promise<boolean>
}

export type ClosedBotGroupThreadsLegacyStorage = {
  getItem: (key: string) => Promise<string | null>
  writeAndReadBack: (key: string, value: string | null) => Promise<string | null>
}

// Refresh active device-store rows weekly so they stay ahead of shipped shells' 30-day draft TTL.
export const CLOSED_BOT_GROUP_THREADS_REFRESH_MS = 7 * 24 * 60 * 60 * 1000

const DEFAULT_LEGACY: ClosedBotGroupThreadsLegacyStorage = {
  getItem: (key) => AsyncStorage.getItem(key),
  writeAndReadBack: persistMirroredReadBack
}

export const closedBotGroupThreadsDeviceKey = (storageKey: string): string =>
  durableDraftRowKey('bot-group-closed-threads', '', storageKey)

export function createDefaultClosedBotGroupThreadsBackend(
  options: {
    getDeviceStore?: () => PageDeviceStore | null
    legacyStorage?: ClosedBotGroupThreadsLegacyStorage
    now?: () => number
  } = {}
): ClosedBotGroupThreadsBackend {
  const getDeviceStore = options.getDeviceStore ?? readPageDeviceStore
  const legacy = options.legacyStorage ?? DEFAULT_LEGACY
  const now = options.now ?? Date.now
  const writeRow = (store: PageDeviceStore, key: string, value: string | null) =>
    store.write('draft', [{ key, value }])

  async function clearObservedLegacy(key: string): Promise<'cleared' | 'absent' | 'refused'> {
    if ((await legacy.getItem(key).catch(() => null)) === null) {
      return 'absent'
    }
    const cleared = await legacy
      .writeAndReadBack(key, null)
      .then((s) => s === null)
      .catch(() => false)
    return cleared ? 'cleared' : 'refused'
  }

  return {
    async read(key) {
      const deviceStore = getDeviceStore()
      if (deviceStore === null) {
        return legacy
          .getItem(key)
          .then((raw) => ({
            ok: true as const,
            record: parseClosedBotGroupThreads(raw),
            hasStoredRow: raw !== null
          }))
          .catch((): ClosedBotGroupThreadsReadResult => ({ ok: false }))
      }
      if (!deviceStore.available()) {
        return { ok: false }
      }
      const deviceKey = closedBotGroupThreadsDeviceKey(key)
      const result = await deviceStore.read('draft', [deviceKey])
      if (result.status !== 'ok') {
        return { ok: false }
      }
      const raw = result.values[0] ?? null
      if (raw === null) {
        // Older 0.0.68..0.0.73 host-area shells reject native.storage.read for this key; treat that as no legacy copy.
        const legacyRecord = parseClosedBotGroupThreads(await legacy.getItem(key).catch(() => null))
        return Object.keys(legacyRecord).length > 0
          ? { ok: true, record: legacyRecord, refresh: true, hasStoredRow: true }
          : { ok: true, record: {}, hasStoredRow: false }
      }
      const decoded = decodeDeviceStoreValue(raw)
      const parsed =
        decoded === undefined
          ? ({ kind: 'corrupt' } as const)
          : parseClosedBotGroupThreadsDeviceValue(decoded)
      if (parsed.kind === 'unsupported-version') {
        return { ok: false }
      }
      if (parsed.kind === 'corrupt') {
        await writeRow(deviceStore, deviceKey, null).catch(() => undefined)
        return { ok: true, record: {}, hasStoredRow: false }
      }
      const stale =
        parsed.savedAt === null || now() - parsed.savedAt >= CLOSED_BOT_GROUP_THREADS_REFRESH_MS
      if (parsed.legacyClearPending) {
        const outcome = await clearObservedLegacy(key)
        if (outcome === 'cleared') {
          await writeRow(deviceStore, deviceKey, null).catch(() => undefined)
          return { ok: true, record: {}, hasStoredRow: false }
        }
        const refresh = outcome === 'refused' && stale
        return { ok: true, record: {}, hasStoredRow: true, ...(refresh ? { refresh } : {}) }
      }
      const refresh = Object.keys(parsed.record).length > 0 && stale
      return {
        ok: true,
        record: parsed.record,
        hasStoredRow: true,
        ...(refresh ? { refresh } : {})
      }
    },

    async write(key, record, activeScope, writeOptions) {
      const deviceStore = getDeviceStore()
      if (deviceStore === null) {
        const serialized = serializeClosedBotGroupThreads(record, activeScope)
        return legacy
          .writeAndReadBack(key, serialized)
          .then((stored) => stored === serialized)
          .catch(() => false)
      }
      if (!deviceStore.available()) {
        return false
      }
      const deviceKey = closedBotGroupThreadsDeviceKey(key)
      if (Object.keys(record).length === 0) {
        const outcome = await clearObservedLegacy(key)
        const value =
          outcome === 'cleared' || writeOptions?.deletingGroup
            ? null
            : encodeClosedBotGroupThreadsDeviceValue({}, activeScope, now(), {
                legacyClearPending: true
              })
        return (await writeRow(deviceStore, deviceKey, value)).written
      }
      const encoded = encodeClosedBotGroupThreadsDeviceValue(record, activeScope, now())
      if (!(await writeRow(deviceStore, deviceKey, encoded)).written) {
        return false
      }
      // Mirror to permanent AsyncStorage so 0.0.74+ shells retain closes past the 30-day draft TTL.
      await legacy
        .writeAndReadBack(key, serializeClosedBotGroupThreads(record, activeScope))
        .catch(() => null)
      return true
    }
  }
}
