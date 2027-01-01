import AsyncStorage from '@react-native-async-storage/async-storage'
import { decodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import { draftStoreKey } from '../drafts/durable-draft-rows'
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

type ClosedBotGroupThreadsReadResult =
  | {
      readonly ok: true
      readonly record: ClosedBotGroupThreadsRecord
      readonly refresh?: boolean
      readonly hasStoredRow?: boolean
      readonly savedAt?: number | null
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
const CLOSED_THREADS_PREFIX = 'orca:closedBotGroupThreads:'
const DEFAULT_LEGACY: ClosedBotGroupThreadsLegacyStorage = {
  getItem: (key) => AsyncStorage.getItem(key),
  writeAndReadBack: persistMirroredReadBack
}

export const closedBotGroupThreadsDeviceKey = (storageKey: string): string =>
  draftStoreKey('bot-group-closed-threads', '', storageKey)

const readErrorCode = (e: unknown): string | null =>
  typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' ? e.code : null

// `closedBotGroupThreadsStorageKey` leaves no colon in the encoded host id.
const hostIdOf = (key: string): string =>
  decodeURIComponent(key.slice(CLOSED_THREADS_PREFIX.length).split(':')[0] ?? '')

function legacyProbeKey(key: string): string | null {
  const start = CLOSED_THREADS_PREFIX.length
  const sep = key.startsWith(CLOSED_THREADS_PREFIX) ? key.indexOf(':', start) : -1
  return sep > start ? `orca:nativeChatTabs:${key.slice(start, sep)}:_` : null
}

export function createDefaultClosedBotGroupThreadsBackend(
  options: {
    getDeviceStore?: (hostId: string) => PageDeviceStore | null
    legacyStorage?: ClosedBotGroupThreadsLegacyStorage
    now?: () => number
  } = {}
): ClosedBotGroupThreadsBackend {
  const getDeviceStore = options.getDeviceStore ?? readPageDeviceStore
  const legacy = options.legacyStorage ?? DEFAULT_LEGACY
  const now = options.now ?? Date.now
  const writeRow = (store: PageDeviceStore, key: string, value: string | null) =>
    store.write('draft', [{ key, value }])
  let legacyKeyDenied = false

  async function readLegacy(
    key: string
  ): Promise<{ status: 'ok'; raw: string | null } | { status: 'denied' | 'failed' }> {
    if (legacyKeyDenied) {
      return { status: 'denied' }
    }
    try {
      return { status: 'ok', raw: await legacy.getItem(key) }
    } catch (error) {
      const code = readErrorCode(error)
      if (code === 'native_verb_ungranted' || code === 'native_verb_unknown') {
        legacyKeyDenied = true
        return { status: 'denied' }
      }
      // Shipped 0.0.68..0.0.73 host-area shells wrap key denials as native_verb_failed; probe an older workspace key to distinguish denial from an AsyncStorage fault.
      const probe = code === 'native_verb_failed' ? legacyProbeKey(key) : null
      if (
        probe === null ||
        !(await legacy.getItem(probe).then(
          () => true,
          () => false
        ))
      ) {
        return { status: 'failed' }
      }
      try {
        return { status: 'ok', raw: await legacy.getItem(key) }
      } catch (retryError) {
        if (readErrorCode(retryError) === 'native_verb_failed') {
          legacyKeyDenied = true
          return { status: 'denied' }
        }
        return { status: 'failed' }
      }
    }
  }

  async function readLegacyFallback(key: string): Promise<ClosedBotGroupThreadsReadResult> {
    const res = await readLegacy(key)
    if (res.status === 'failed') {
      return { ok: false }
    }
    const record = res.status === 'ok' ? parseClosedBotGroupThreads(res.raw) : {}
    return Object.keys(record).length > 0
      ? { ok: true, record, refresh: true, hasStoredRow: true }
      : { ok: true, record: {}, hasStoredRow: false }
  }

  async function clearObservedLegacy(
    key: string
  ): Promise<'cleared' | 'absent' | 'denied' | 'refused' | 'failed'> {
    const res = await readLegacy(key)
    if (res.status !== 'ok') {
      return res.status
    }
    if (res.raw === null) {
      return 'absent'
    }
    const cleared = await legacy.writeAndReadBack(key, null).then(
      (s) => s === null,
      () => false
    )
    return cleared ? 'cleared' : 'refused'
  }

  return {
    async read(key) {
      const deviceStore = getDeviceStore(hostIdOf(key))
      if (deviceStore === null) {
        return legacy.getItem(key).then(
          (raw) => ({
            ok: true as const,
            record: parseClosedBotGroupThreads(raw),
            hasStoredRow: raw !== null
          }),
          (): ClosedBotGroupThreadsReadResult => ({ ok: false })
        )
      }
      const result = deviceStore.available()
        ? await deviceStore.read('draft', [closedBotGroupThreadsDeviceKey(key)])
        : null
      if (result?.status !== 'ok') {
        return { ok: false }
      }
      const raw = result.values[0] ?? null
      if (raw === null) {
        return readLegacyFallback(key)
      }
      const decoded = decodeDeviceStoreValue(raw)
      const parsed =
        decoded === undefined
          ? ({ kind: 'corrupt' } as const)
          : parseClosedBotGroupThreadsDeviceValue(decoded)
      if (parsed.kind === 'unsupported-version') {
        return { ok: false }
      }
      const deviceKey = closedBotGroupThreadsDeviceKey(key)
      if (parsed.kind === 'corrupt') {
        await writeRow(deviceStore, deviceKey, null).catch(() => undefined)
        return readLegacyFallback(key)
      }
      const stale =
        parsed.savedAt === null || now() - parsed.savedAt >= CLOSED_BOT_GROUP_THREADS_REFRESH_MS
      if (parsed.legacyClearPending) {
        const outcome = await clearObservedLegacy(key)
        if (outcome === 'cleared') {
          const deleted = await writeRow(deviceStore, deviceKey, null).then(
            (r) => r.written,
            () => false
          )
          return { ok: true, record: {}, hasStoredRow: !deleted }
        }
        return {
          ok: true,
          record: {},
          hasStoredRow: true,
          ...(outcome !== 'denied' && stale ? { refresh: true } : {})
        }
      }
      return {
        ok: true,
        record: parsed.record,
        hasStoredRow: true,
        savedAt: parsed.savedAt,
        ...(Object.keys(parsed.record).length > 0 && stale ? { refresh: true } : {})
      }
    },

    async write(key, record, activeScope, writeOptions) {
      const deviceStore = getDeviceStore(hostIdOf(key))
      if (deviceStore === null) {
        const serialized = serializeClosedBotGroupThreads(record, activeScope)
        return legacy.writeAndReadBack(key, serialized).then(
          (stored) => stored === serialized,
          () => false
        )
      }
      if (!deviceStore.available()) {
        return false
      }
      const deviceKey = closedBotGroupThreadsDeviceKey(key)
      if (Object.keys(record).length === 0) {
        const outcome = await clearObservedLegacy(key)
        const value =
          outcome === 'cleared' || outcome === 'denied' || writeOptions?.deletingGroup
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
      if (!legacyKeyDenied) {
        const serialized = serializeClosedBotGroupThreads(record, activeScope)
        await legacy.writeAndReadBack(key, serialized).catch(() => null)
      }
      return true
    }
  }
}
