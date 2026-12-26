import {
  recoverableChatRow,
  readLegacyChatRow,
  removeLegacyRecovery
} from './mobile-native-chat-recovery-row'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { workspaceScopedKey } from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import {
  emitPendingInactiveWork,
  onPageAppInactive
} from '../../../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { readPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  draftTabsFor,
  reopenedTabs,
  type DraftTabs,
  type ListedChat
} from './mobile-native-chat-draft-tabs'
import { persistMirroredReadBack } from '../../../../storage/mirrored-storage-keys'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import {
  fitSavedDrafts,
  parseSavedDrafts,
  savedDraftsValue,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'
import {
  deviceStoreDraftBackend,
  durableDraftRow,
  durableDraftRowKey,
  type DurableDraftRow,
  type DurableDraftRowBackend
} from '../../../../drafts/durable-draft-rows'
import {
  closeSavedMobileNativeChatAnnotations,
  flushMobileNativeChatAnnotationsSave,
  loadMobileNativeChatAnnotations,
  markAnnotationTransfer,
  retainSavedMobileNativeChatAnnotations
} from '../annotations/mobile-native-chat-annotations-persistence'

// Why this slot: every shell since 0.0.59 lets session pages keep it, and #37900 retired the terminal drafts it held.
// It is the store for shells without the device store, and older documents may still write it.
const LEGACY_PREFIX = 'orca:terminalDrafts:'

export type MobileNativeChatDraftSource = {
  // Every scope's saveable draft; only tab scopes are kept.
  saved: () => Map<string, MobileNativeChatSavedDraft>
  // Puts back a saved draft unless the tab already holds user input.
  restore: (scope: string, draft: MobileNativeChatSavedDraft, notesScope: string) => void
  // Takes everything unsent from one tab scope to another.
  move: (from: string, to: string) => void
}

type Workspace = {
  hostId: string
  worktreeId: string
  row: DurableDraftRow
  // Retirements seen before the load lands; the load must not bring those tabs back.
  retainedTabs: ReadonlySet<string> | null
  closedTabs: Set<string>
  tabs: DraftTabs
  // Only unsaved composer text changes hold a staged page update.
  editedTabs: Set<string>
}

const workspaces = new Map<string, Workspace>()
// Set by the draft store when it loads; nothing is read or saved before then.
let source: MobileNativeChatDraftSource | null = null

export function setMobileNativeChatDraftSource(next: MobileNativeChatDraftSource): void {
  source = next
}

function legacyBackend(key: string): DurableDraftRowBackend {
  return {
    read: async () => {
      try {
        const raw = await AsyncStorage.getItem(key)
        return { ok: true, value: JSON.parse(raw ?? 'null') }
      } catch {
        return { ok: false }
      }
    },
    write: async (value) => {
      const raw = value === null ? null : JSON.stringify(value)
      return (await persistMirroredReadBack(key, raw)) === raw
    }
  }
}

// Each load imports the legacy slot (a document on an older build can write it again), store tabs winning, then deletes it.
function deviceStoreBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const store = readPageDeviceStore()
  const fit = (value: unknown, fits: (value: unknown) => boolean) =>
    fitSavedDrafts(value, (value) => value, fits, new Set())
  if (!store?.available()) {
    return recoverableChatRow(workspace, 'drafts', legacyBackend(legacyKey), null, fit)
  }
  const key = durableDraftRowKey('chat', workspace.worktreeId, '')
  const row = recoverableChatRow(
    workspace,
    'drafts',
    deviceStoreDraftBackend(store, key),
    store,
    fit
  )
  return {
    startEarlyWrite: (_, write) => store.startEarlyWrite?.(key, write),
    read: async () => {
      const [stored, legacy] = await Promise.all([
        row.read(),
        readLegacyChatRow(workspace, 'drafts', legacyKey)
          .then((raw) => parseSavedDrafts(JSON.parse(raw ?? 'null')))
          .catch(() => new Map<string, MobileNativeChatSavedDraft>())
      ])
      if (!stored.ok || legacy.size === 0) {
        return stored
      }
      const merged = new Map([...legacy, ...parseSavedDrafts(stored.value)])
      const value = savedDraftsValue(merged)
      if ((await row.write(value)) && (await removeLegacyRecovery(workspace, 'drafts'))) {
        await persistMirroredReadBack(legacyKey, null)
      }
      return { ok: true, value }
    },
    write: row.write
  }
}

function draftBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const backend = deviceStoreBackend(workspace, legacyKey)
  return {
    ...backend,
    read: async () => {
      const result = await backend.read()
      if (result.ok && result.value) {
        // A save can initiate this read too. Do not start a restored hold before its notes load.
        const drafts = parseSavedDrafts(result.value)
        const needsNotes = [...drafts.values()].some(
          (draft) =>
            draft.inFlight.some((send) => send.omitFromHistory) ||
            draft.queued?.some((send) => send.submittedNotes?.length)
        )
        if (
          needsNotes &&
          !(await loadMobileNativeChatAnnotations(workspace.hostId, workspace.worktreeId))
        ) {
          return { ok: false }
        }
      }
      return result
    }
  }
}

function workspaceFor(hostId: string, worktreeId: string): Workspace {
  const legacyKey = workspaceScopedKey(LEGACY_PREFIX, hostId, worktreeId)
  let workspace = workspaces.get(legacyKey)
  if (!workspace) {
    const created: Workspace = {
      hostId,
      worktreeId,
      retainedTabs: null,
      closedTabs: new Set(),
      tabs: draftTabsFor(hostId, worktreeId),
      editedTabs: new Set(),
      row: durableDraftRow(legacyKey, {
        backend: () => draftBackend(created, legacyKey),
        snapshot: () => snapshot(created),
        saved: () => {
          created.editedTabs.clear()
          markAnnotationTransfer(hostId, worktreeId, false)
        },
        restore: (value) => restore(created, value)
      })
    }
    workspace = created
    workspaces.set(legacyKey, workspace)
    onPageAppInactive(created.row.tryEarlySave, () => created.editedTabs.size > 0)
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

function markTextPending(workspace: Workspace, tabId: string): void {
  if (!workspace.editedTabs.has(tabId)) {
    workspace.editedTabs.add(tabId)
    emitPendingInactiveWork()
  }
}

function moveReopened(workspace: Workspace): void {
  if (workspace.row.state() === 'pending') {
    return
  }
  const prefix = `${workspace.hostId}\0${workspace.worktreeId}\0`
  for (const [from, to] of reopenedTabs(workspace.tabs)) {
    source?.move(`${prefix}${from}`, `${prefix}${to}`)
  }
}

function restore(workspace: Workspace, value: unknown): void {
  const saved = parseSavedDrafts(value)
  const reopened = reopenedTabs(workspace.tabs, saved)
  const prefix = `${workspace.hostId}\0${workspace.worktreeId}\0`
  for (const [tabId, draft] of saved) {
    const live = (workspace.retainedTabs?.has(tabId) ?? true) || reopened.has(tabId)
    if (live && !workspace.closedTabs.has(tabId)) {
      source?.restore(prefix + tabId, draft, prefix + (reopened.get(tabId) ?? tabId))
    } else if (draft.text) {
      // A late read found text that the queued retirement still needs to remove.
      markTextPending(workspace, tabId)
    }
  }
  workspace.retainedTabs = null
  workspace.closedTabs.clear()
  moveReopened(workspace)
}

function snapshot(workspace: Workspace): unknown {
  const drafts = new Map<string, MobileNativeChatSavedDraft>()
  for (const [scope, draft] of source?.saved() ?? []) {
    const tab = tabOf(scope)
    if (tab?.workspace === workspace) {
      const sessionId = workspace.tabs.sessions.get(tab.tabId)
      drafts.set(tab.tabId, sessionId ? { sessionId, ...draft } : draft)
    }
  }
  return savedDraftsValue(drafts)
}

/** True once the saved drafts are in; a refused read leaves them for a later retry. */
export async function loadMobileNativeChatDrafts(
  hostId: string,
  worktreeId: string
): Promise<boolean> {
  const { row } = workspaceFor(hostId, worktreeId)
  await Promise.all([row.load(), loadMobileNativeChatAnnotations(hostId, worktreeId)])
  return row.state() === 'loaded'
}

/** Typing coalesces; clears save at once so a sent draft cannot come back. */
export function saveMobileNativeChatDraft(
  scope: string,
  timing: 'immediate' | 'deferred',
  editedText = false,
  transferring = false
): void {
  const tab = source ? tabOf(scope) : null
  if (tab) {
    if (editedText) {
      markTextPending(tab.workspace, tab.tabId)
    }
    if (transferring) {
      markAnnotationTransfer(tab.workspace.hostId, tab.workspace.worktreeId, true)
    }
    tab.workspace.row.save(timing, editedText || transferring)
  }
}

/** Flushes a seeded draft to durable storage before navigating to a separate session document. */
export async function flushMobileNativeChatDraftSave(scope: string): Promise<void> {
  const tab = source ? tabOf(scope) : null
  if (!tab) {
    return
  }
  tab.workspace.row.save('immediate')
  await tab.workspace.row.load()
  await flushMobileNativeChatAnnotationsSave(scope)
}

/** Remembers each shown chat's session, so its unsent text is found once the chat returns under another tab id. */
export function recordMobileNativeChatTabSessions(
  hostId: string,
  worktreeId: string,
  tabs: readonly MobileSessionTab[]
): void {
  const { sessions } = draftTabsFor(hostId, worktreeId)
  for (const tab of tabs) {
    if (tab.type === 'agent-session') {
      sessions.set(tab.id, tab.sessionId)
    }
  }
}

/** Gives reopened chats what was unsent under their old tab ids; returns those still waiting for their saved drafts. */
export function moveReopenedMobileNativeChatDrafts(
  hostId: string,
  worktreeId: string,
  chats: readonly ListedChat[]
): string[] {
  const workspace = workspaceFor(hostId, worktreeId)
  workspace.tabs.listedChats = chats
  if (workspace.row.state() === 'pending') {
    // A row that was empty restores nothing, so its load moves what was typed meanwhile.
    void workspace.row.load().then(() => moveReopened(workspace))
    return [...reopenedTabs(workspace.tabs).keys()]
  }
  moveReopened(workspace)
  return []
}

// Both retirements also hold for a load still in flight, so a retired tab's saved draft never returns.
export function retainSavedMobileNativeChatDrafts(
  hostId: string,
  worktreeId: string,
  tabIds: readonly string[]
): void {
  const workspace = workspaceFor(hostId, worktreeId)
  if (workspace.row.state() === 'pending') {
    workspace.retainedTabs = new Set(tabIds)
  }
  workspace.row.save('immediate')
  retainSavedMobileNativeChatAnnotations(hostId, worktreeId, tabIds)
}

export function closeSavedMobileNativeChatDraft(scope: string): void {
  const tab = tabOf(scope)
  if (tab) {
    if (tab.workspace.row.state() === 'pending') {
      tab.workspace.closedTabs.add(tab.tabId)
    }
    tab.workspace.row.save('immediate')
  }
  closeSavedMobileNativeChatAnnotations(scope)
}
