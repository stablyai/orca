import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  CHAT_ANNOTATIONS_STORAGE_PREFIX,
  PAGE_STORAGE_MAX_VALUE_CHARS,
  workspaceScopedKey
} from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import { readPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  encodeDeviceStoreValue
} from '../../../../device-store/device-store-value-codec'
import { persistMirroredReadBack } from '../../../../storage/mirrored-storage-keys'
import {
  deviceStoreDraftBackend,
  durableDraftRow,
  workspaceDraftRowKey,
  type DurableDraftRow,
  type DurableDraftRowBackend
} from '../../../../drafts/durable-draft-rows'
import {
  fitSavedAnnotations,
  hasSavedAnnotationsLegacyClearPending,
  isUnsupportedSavedAnnotationsVersion,
  parseSavedAnnotations,
  savedAnnotationsValue,
  type MobileNativeChatSavedTabAnnotations
} from './mobile-native-chat-saved-annotations'

export type MobileNativeChatAnnotationsSource = {
  saved: () => Map<string, MobileNativeChatSavedTabAnnotations>
  restore: (scope: string, saved: MobileNativeChatSavedTabAnnotations) => void
}

type Workspace = {
  hostId: string
  worktreeId: string
  row: DurableDraftRow
  retainedTabs: ReadonlySet<string> | null
  closedTabs: Set<string>
}

const workspaces = new Map<string, Workspace>()
let source: MobileNativeChatAnnotationsSource | null = null

export function setMobileNativeChatAnnotationsSource(
  next: MobileNativeChatAnnotationsSource
): void {
  source = next
}

export function mobileNativeChatAnnotationsLegacyKey(hostId: string, worktreeId: string): string {
  return workspaceScopedKey(CHAT_ANNOTATIONS_STORAGE_PREFIX, hostId, worktreeId)
}

export function mobileNativeChatAnnotationsDeviceKey(hostId: string, worktreeId: string): string {
  return workspaceDraftRowKey('chatAnnotations', { hostId, worktreeId }, 'v1')
}

const encodeLegacySlot = (value: unknown): string | null =>
  value === null ? null : JSON.stringify(value)

type LegacySlotRead =
  | { readonly status: 'empty' }
  | { readonly status: 'ok'; readonly tabs: Map<string, MobileNativeChatSavedTabAnnotations> }
  | { readonly status: 'unsupported-version' }
  | { readonly status: 'read-error' }

async function readLegacySlotRaw(key: string): Promise<LegacySlotRead> {
  let raw: string | null
  try {
    raw = await AsyncStorage.getItem(key)
  } catch {
    return { status: 'read-error' }
  }
  if (raw === null || raw === '') {
    return { status: 'empty' }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isUnsupportedSavedAnnotationsVersion(parsed)) {
      return { status: 'unsupported-version' }
    }
    return { status: 'ok', tabs: parseSavedAnnotations(parsed) }
  } catch {
    return { status: 'ok', tabs: new Map() }
  }
}

function legacyBackend(key: string): DurableDraftRowBackend {
  return {
    read: async () => {
      const read = await readLegacySlotRaw(key)
      if (read.status === 'read-error' || read.status === 'unsupported-version') {
        return { ok: false }
      }
      return {
        ok: true,
        value: savedAnnotationsValue(read.status === 'ok' ? read.tabs : new Map())
      }
    },
    write: async (value) => {
      const fitted = fitSavedAnnotations(
        value,
        encodeLegacySlot,
        (encoded) => (encoded?.length ?? 0) <= PAGE_STORAGE_MAX_VALUE_CHARS
      )
      return (await persistMirroredReadBack(key, fitted)) === fitted
    }
  }
}

async function tryClearLegacySlot(key: string): Promise<boolean> {
  try {
    const readBack = await persistMirroredReadBack(key, null)
    return readBack === null || readBack === ''
  } catch {
    return false
  }
}

function fitDeviceSavedAnnotations(value: unknown): unknown {
  return fitSavedAnnotations(
    value,
    (fitted) => fitted,
    (fitted) =>
      fitted === null || encodeDeviceStoreValue(fitted).length <= DEVICE_STORE_MAX_VALUE_LENGTH
  )
}

function deviceStoreBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const store = readPageDeviceStore()
  if (!store?.available()) {
    return legacyBackend(legacyKey)
  }
  const row = deviceStoreDraftBackend(store, workspace.row.key)
  let legacyClearPending = false
  return {
    read: async () => {
      const [stored, legacy] = await Promise.all([row.read(), readLegacySlotRaw(legacyKey)])
      if (!stored.ok || isUnsupportedSavedAnnotationsVersion(stored.value)) {
        return { ok: false }
      }
      const storedTabs = parseSavedAnnotations(stored.value)
      if (hasSavedAnnotationsLegacyClearPending(stored.value)) {
        if (legacy.status === 'unsupported-version') {
          return { ok: true, value: stored.value }
        }
        // Durable tombstone/flag means the device row is authoritative; never merge stale legacy back.
        const legacyClean = legacy.status === 'empty' || (await tryClearLegacySlot(legacyKey))
        if (legacyClean) {
          const cleanValue = fitDeviceSavedAnnotations(savedAnnotationsValue(storedTabs))
          if (await row.write(cleanValue)) {
            legacyClearPending = false
            return { ok: true, value: cleanValue }
          }
        }
        legacyClearPending = true
        return { ok: true, value: stored.value }
      }
      if (legacy.status === 'read-error') {
        // Keep boot non-blocking, but mark legacy cleanup pending so clears cannot strand a stale legacy copy.
        legacyClearPending = true
        if (storedTabs.size === 0) {
          return stored
        }
        return {
          ok: true,
          value: savedAnnotationsValue(storedTabs, { legacyClearPending: true })
        }
      }
      if (legacy.status !== 'ok' || legacy.tabs.size === 0) {
        return stored
      }
      const merged = new Map([...legacy.tabs, ...storedTabs])
      const pendingValue = fitDeviceSavedAnnotations(
        savedAnnotationsValue(merged, { legacyClearPending: true })
      )
      if (!(await row.write(pendingValue))) {
        legacyClearPending = true
        return { ok: true, value: pendingValue }
      }
      if (await tryClearLegacySlot(legacyKey)) {
        const cleanValue = fitDeviceSavedAnnotations(savedAnnotationsValue(merged))
        if (await row.write(cleanValue)) {
          legacyClearPending = false
          return { ok: true, value: cleanValue }
        }
      }
      legacyClearPending = true
      return { ok: true, value: pendingValue }
    },
    write: async (value) => {
      if (legacyClearPending) {
        legacyClearPending = !(await tryClearLegacySlot(legacyKey))
      }
      const targetValue = legacyClearPending
        ? savedAnnotationsValue(parseSavedAnnotations(value), { legacyClearPending: true })
        : value
      const written = await row.write(fitDeviceSavedAnnotations(targetValue))
      if (!written) {
        return false
      }
      return !legacyClearPending
    }
  }
}

function workspaceFor(hostId: string, worktreeId: string): Workspace {
  const legacyKey = mobileNativeChatAnnotationsLegacyKey(hostId, worktreeId)
  let workspace = workspaces.get(legacyKey)
  if (!workspace) {
    const created: Workspace = {
      hostId,
      worktreeId,
      retainedTabs: null,
      closedTabs: new Set(),
      row: durableDraftRow(mobileNativeChatAnnotationsDeviceKey(hostId, worktreeId), {
        backend: () => deviceStoreBackend(created, legacyKey),
        snapshot: () => snapshot(created),
        restore: (value) => restore(created, value)
      })
    }
    workspace = created
    workspaces.set(legacyKey, workspace)
  }
  return workspace
}

// Only tab scopes (`host\0worktree\0tab`) are saved; queued-message edits stay in memory.
function tabOf(scope: string): { workspace: Workspace; tabId: string } | null {
  const [hostId, worktreeId, tabId, ...rest] = scope.split('\0')
  return hostId && worktreeId && tabId && rest.length === 0
    ? { workspace: workspaceFor(hostId, worktreeId), tabId }
    : null
}

function restore(workspace: Workspace, value: unknown): void {
  for (const [tabId, saved] of parseSavedAnnotations(value)) {
    const live = workspace.retainedTabs?.has(tabId) ?? true
    if (live && !workspace.closedTabs.has(tabId)) {
      source?.restore(`${workspace.hostId}\0${workspace.worktreeId}\0${tabId}`, saved)
    }
  }
  workspace.retainedTabs = null
  workspace.closedTabs.clear()
}

function snapshot(workspace: Workspace): unknown {
  const tabs = new Map<string, MobileNativeChatSavedTabAnnotations>()
  for (const [scope, saved] of source?.saved() ?? []) {
    const tab = tabOf(scope)
    if (tab?.workspace === workspace) {
      tabs.set(tab.tabId, saved)
    }
  }
  return savedAnnotationsValue(tabs)
}

export async function loadMobileNativeChatAnnotations(
  hostId: string,
  worktreeId: string
): Promise<boolean> {
  const { row } = workspaceFor(hostId, worktreeId)
  await row.load()
  return row.state() === 'loaded'
}

export function saveMobileNativeChatAnnotations(
  scope: string,
  timing: 'immediate' | 'deferred'
): void {
  if (source) {
    tabOf(scope)?.workspace.row.save(timing)
  }
}

export async function flushMobileNativeChatAnnotationsSave(scope: string): Promise<void> {
  const tab = source ? tabOf(scope) : null
  if (!tab) {
    return
  }
  tab.workspace.row.save('immediate')
  await tab.workspace.row.load()
}

export function retainSavedMobileNativeChatAnnotations(
  hostId: string,
  worktreeId: string,
  tabIds: readonly string[]
): void {
  const workspace = workspaceFor(hostId, worktreeId)
  if (workspace.row.state() === 'pending') {
    workspace.retainedTabs = new Set(tabIds)
  }
  workspace.row.save('immediate')
}

export function closeSavedMobileNativeChatAnnotations(scope: string): void {
  const tab = tabOf(scope)
  if (tab) {
    if (tab.workspace.row.state() === 'pending') {
      tab.workspace.closedTabs.add(tab.tabId)
    }
    tab.workspace.row.save('immediate')
  }
}
