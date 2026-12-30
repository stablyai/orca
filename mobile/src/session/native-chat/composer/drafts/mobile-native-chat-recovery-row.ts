import AsyncStorage from '@react-native-async-storage/async-storage'
import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'
import { chatRecoveryDeviceKey } from '../../../../drafts/chat-annotation-key'
import {
  deviceStoreDraftBackend,
  draftTextHash,
  fitsDeviceStore,
  type DurableDraftRowBackend
} from '../../../../drafts/durable-draft-rows'
import {
  encodeDeviceStoreValue,
  decodeDeviceStoreValue
} from '../../../../device-store/device-store-value-codec'
import type { PageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  CHAT_RECOVERY_PREFIXES,
  PAGE_STORAGE_MAX_VALUE_CHARS,
  workspaceScopedKey
} from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import { persistMirroredReadBack } from '../../../../storage/mirrored-storage-keys'

type Part = keyof typeof CHAT_RECOVERY_PREFIXES
type Workspace = { hostId: string; worktreeId: string }
const failures = new Set<string>()
const changes = createListenerSet()
export const subscribeChatSaveFailures = changes.subscribe

export function chatSaveFailed(scope: string | null): boolean {
  if (!scope) {
    return false
  }
  const [host, workspace] = scope.split('\0')
  const key = host + '\0' + workspace + '\0'
  return failures.has(key + 'drafts') || failures.has(key + 'annotations')
}

function report(key: string, saved: boolean): boolean {
  if (saved) {
    if (failures.delete(key)) {
      changes.notify()
    }
  } else if (!failures.has(key)) {
    failures.add(key)
    changes.notify()
  }
  return saved
}

// Keep only the missing part. An older client may replace the main row before we come back.
function difference(base: string, next: string) {
  let start = 0
  const limit = Math.min(base.length, next.length)
  while (start < limit && base[start] === next[start]) {
    start++
  }
  let end = 0
  while (end < limit - start && base[base.length - end - 1] === next[next.length - end - 1]) {
    end++
  }
  return {
    v: 1,
    base: draftTextHash(base),
    start,
    end,
    insert: next.slice(start, next.length - end)
  }
}

function recover(base: string, backup: unknown): unknown {
  if (
    !backup ||
    typeof backup !== 'object' ||
    !('v' in backup) ||
    backup.v !== 1 ||
    !('base' in backup) ||
    backup.base !== draftTextHash(base) ||
    !('start' in backup) ||
    typeof backup.start !== 'number' ||
    !Number.isSafeInteger(backup.start) ||
    !('end' in backup) ||
    typeof backup.end !== 'number' ||
    !Number.isSafeInteger(backup.end) ||
    backup.start < 0 ||
    backup.end < 0 ||
    backup.start + backup.end > base.length ||
    !('insert' in backup) ||
    typeof backup.insert !== 'string'
  ) {
    return undefined
  }
  try {
    if ('split' in backup && backup.split === true) {
      const row: unknown = JSON.parse(base)
      return row &&
        typeof row === 'object' &&
        'recoveryPrefix' in row &&
        typeof row.recoveryPrefix === 'string'
        ? JSON.parse(row.recoveryPrefix + backup.insert)
        : undefined
    }
    return JSON.parse(
      base.slice(0, backup.start) + backup.insert + base.slice(base.length - backup.end)
    )
  } catch {
    return undefined
  }
}

function recoveryKey({ hostId, worktreeId }: Workspace, part: Part): string {
  return workspaceScopedKey(CHAT_RECOVERY_PREFIXES[part], hostId, worktreeId)
}

function legacyRecovery(key: string): DurableDraftRowBackend {
  return {
    read: async () => {
      try {
        const raw = await AsyncStorage.getItem(key)
        const value = raw ? decodeDeviceStoreValue(raw) : null
        return value === undefined ? { ok: false } : { ok: true, value }
      } catch {
        return { ok: false }
      }
    },
    write: async (value) => {
      const raw = value === null ? null : encodeDeviceStoreValue(value)
      return (
        (!raw || raw.length <= PAGE_STORAGE_MAX_VALUE_CHARS) &&
        (await persistMirroredReadBack(key, raw)) === raw
      )
    }
  }
}

export async function readLegacyChatRow(
  workspace: Workspace,
  part: Part,
  key: string
): Promise<string | null> {
  const [raw, held] = await Promise.all([
    AsyncStorage.getItem(key),
    legacyRecovery(recoveryKey(workspace, part)).read()
  ])
  if (!held.ok) {
    throw new Error('Could not read chat recovery')
  }
  if (held.value == null) {
    return raw
  }
  const value = recover(raw ?? 'null', held.value)
  return value === undefined ? raw : value === null ? null : JSON.stringify(value)
}

export async function removeLegacyRecovery(workspace: Workspace, part: Part): Promise<boolean> {
  const key = recoveryKey(workspace, part)
  return !(await AsyncStorage.getItem(key)) || (await persistMirroredReadBack(key, null)) === null
}

export function recoverableChatRow(
  workspace: Workspace,
  part: Part,
  primary: DurableDraftRowBackend,
  store: PageDeviceStore | null,
  fit: (value: unknown, fits: (candidate: unknown) => boolean) => unknown,
  fitsPrimary?: (value: unknown) => boolean
): DurableDraftRowBackend {
  const { hostId, worktreeId } = workspace
  const key = [hostId, worktreeId, part].join('\0')
  const backup = store
    ? store.scopedAnnotations && store.allowsChatRecovery?.(hostId, worktreeId)
      ? deviceStoreDraftBackend(store, chatRecoveryDeviceKey(hostId, worktreeId, part))
      : null
    : legacyRecovery(recoveryKey(workspace, part))
  const fits =
    fitsPrimary ??
    (store
      ? fitsDeviceStore
      : (value: unknown) => JSON.stringify(value).length <= PAGE_STORAGE_MAX_VALUE_CHARS)
  const fitsRecovery = store
    ? fitsDeviceStore
    : (value: unknown) => encodeDeviceStoreValue(value).length <= PAGE_STORAGE_MAX_VALUE_CHARS
  const empty = part === 'drafts' ? { chatDrafts: {} } : { v: 1, tabs: {} }
  let previous: unknown = null
  let secondary: unknown = null
  let sequence = 0

  async function save(value: unknown, signal?: AbortSignal): Promise<boolean> {
    const id = ++sequence
    const whole = fits(value)
    if (!whole && !backup) {
      return report(key, false)
    }
    const priorRecovery = secondary
    let target = whole ? value : fit(value, fits)
    let overflow
    if (!whole && backup) {
      const next = JSON.stringify(value)
      overflow = difference(JSON.stringify(target), next)
      // A single large message cannot be split by the tab fitter. Older readers ignore the prefix.
      if (!fitsRecovery(overflow)) {
        const middle = Math.floor(next.length / 2)
        const split = {
          ...(target && typeof target === 'object' ? target : empty),
          recoveryPrefix: next.slice(0, middle)
        }
        const rest = {
          v: 1,
          base: draftTextHash(JSON.stringify(split)),
          split: true,
          start: 0,
          end: 0,
          insert: next.slice(middle)
        }
        if (!fits(split) || !fitsRecovery(rest)) {
          return report(key, false)
        }
        target = split
        overflow = rest
      }
    }
    // Do not replace an intact draft with a truncated one if the overflow cannot be saved.
    if (overflow && backup) {
      if (!(await backup.write(overflow).catch(() => false))) {
        return report(key, false)
      }
      secondary = overflow
    }
    const written = await primary.write(target, signal).catch(() => false)
    if (id !== sequence || signal?.aborted) {
      return false
    }
    if (written) {
      previous = target
    }
    if (written && overflow) {
      return report(key, true)
    }
    if (written && whole) {
      if (secondary && backup) {
        if (await backup.write(null).catch(() => false)) {
          secondary = null
        } else if (value === null && (await primary.write(empty).catch(() => false))) {
          previous = empty
        }
      }
      return report(key, !secondary)
    }
    if (!backup) {
      return report(key, false)
    }
    const change = difference(JSON.stringify(previous), JSON.stringify(value))
    const saved = fitsRecovery(change) && (await backup.write(change).catch(() => false))
    if (saved) {
      secondary = change
    } else if (overflow && (await backup.write(priorRecovery).catch(() => false))) {
      secondary = priorRecovery
    }
    return id === sequence && report(key, saved)
  }

  return {
    read: async () => {
      const [stored, held] = await Promise.all([primary.read(), backup?.read()])
      if (!stored.ok || (held && !held.ok)) {
        return { ok: false }
      }
      previous = stored.value
      secondary = held?.value ?? null
      if (!secondary) {
        return stored
      }
      const value = recover(JSON.stringify(previous), held?.value)
      if (value === undefined) {
        // The primary was replaced independently. A later clear must not revive this stale patch.
        if (backup && (await backup.write(null).catch(() => false))) {
          secondary = null
        }
        return stored
      }
      if (fits(value)) {
        await save(value)
      }
      return { ok: true, value }
    },
    write: save
  }
}
