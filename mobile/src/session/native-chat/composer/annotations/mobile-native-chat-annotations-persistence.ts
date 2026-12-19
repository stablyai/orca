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

async function readLegacySlotRaw(
  key: string
): Promise<
  | { readonly ok: true; readonly tabs: Map<string, MobileNativeChatSavedTabAnnotations> }
  | { readonly ok: false }
> {
  let raw: string | null
  try {
    raw = await AsyncStorage.getItem(key)
  } catch {
    return { ok: false }
  }
  if (raw === null) {
    return { ok: true, tabs: new Map() }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isUnsupportedSavedAnnotationsVersion(parsed)) {
      return { ok: false }
    }
    return { ok: true, tabs: parseSavedAnnotations(parsed) }
  } catch {
    return { ok: true, tabs: new Map() }
  }
}

function legacyBackend(key: string): DurableDraftRowBackend {
  return {
    read: async () => {
      const read = await readLegacySlotRaw(key)
      return read.ok ? { ok: true, value: savedAnnotationsValue(read.tabs) } : { ok: false }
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

function deviceStoreBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const store = readPageDeviceStore()
  if (!store?.available()) {
    return legacyBackend(legacyKey)
  }
  const row = deviceStoreDraftBackend(store, workspace.row.key)
  let legacyClearPending = false
  return {
    read: async () => {
      const [stored, legacy] = await Promise.all([
        row.read(),
        readLegacySlotRaw(legacyKey).then((result) =>
          result.ok ? result.tabs : new Map<string, MobileNativeChatSavedTabAnnotations>()
        )
      ])
      if (!stored.ok) {
        return stored
      }
      if (isUnsupportedSavedAnnotationsVersion(stored.value)) {
        return { ok: false }
      }
      if (legacy.size === 0) {
        return stored
      }
      const merged = new Map([...legacy, ...parseSavedAnnotations(stored.value)])
      const value = savedAnnotationsValue(merged)
      if (await row.write(value)) {
        legacyClearPending = !(await tryClearLegacySlot(legacyKey))
      } else {
        legacyClearPending = true
      }
      return { ok: true, value }
    },
    write: async (value) => {
      const written = await row.write(
        fitSavedAnnotations(
          value,
          (fitted) => fitted,
          (fitted) => encodeDeviceStoreValue(fitted).length <= DEVICE_STORE_MAX_VALUE_LENGTH
        )
      )
      if (!written) {
        return false
      }
      if (legacyClearPending) {
        legacyClearPending = !(await tryClearLegacySlot(legacyKey))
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
