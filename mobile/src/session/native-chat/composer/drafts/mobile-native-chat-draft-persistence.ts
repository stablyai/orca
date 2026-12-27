import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  PAGE_STORAGE_MAX_VALUE_CHARS,
  workspaceScopedKey
} from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import {
  emitPendingInactiveWork,
  onPageAppInactive
} from '../../../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { readPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-host-tab-id'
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
  fitsDeviceStore,
  durableDraftRow,
  durableDraftRowKey,
  type DurableDraftRow,
  type DurableDraftRowBackend
} from '../../../../drafts/durable-draft-rows'

// Why this slot: every shell since 0.0.59 lets session pages keep it, and #37900 retired the terminal drafts it held.
// It is the store for shells without the device store, and older documents may still write it.
const LEGACY_PREFIX = 'orca:terminalDrafts:'

export type MobileNativeChatDraftSource = {
  // Every scope's saveable draft; only tab scopes are kept.
  saved: () => Map<string, MobileNativeChatSavedDraft>
  // Puts back a saved draft unless the tab already holds user input.
  restore: (scope: string, draft: MobileNativeChatSavedDraft) => void
  // Takes everything unsent from one tab scope to another.
  move: (from: string, to: string) => void
  // Every scope `move` could take something from.
  held: () => string[]
}

/** A chat in the host's tab list; reopened, it can come back under another tab id. */
export type MobileNativeChatListedChat = { id: string; sessionId: string }

type Workspace = {
  hostId: string
  worktreeId: string
  row: DurableDraftRow
  // Retirements seen before the load lands; the load must not bring those tabs back.
  retainedTabs: ReadonlySet<string> | null
  closedTabs: Set<string>
  listedChats: readonly MobileNativeChatListedChat[]
  // By tab id, tabs no longer listed included.
  sessions: Map<string, string>
  // Only unsaved composer text changes hold a staged page update.
  editedTabs: Set<string>
  omittedText: Set<string>
}

const workspaces = new Map<string, Workspace>()
// Set by the draft store when it loads; nothing is read or saved before then.
let source: MobileNativeChatDraftSource | null = null

export function setMobileNativeChatDraftSource(next: MobileNativeChatDraftSource): void {
  source = next
}

const encodeLegacySlot = (value: unknown): string | null =>
  value === null ? null : JSON.stringify(value)

async function readLegacySlot(key: string): Promise<Map<string, MobileNativeChatSavedDraft>> {
  const raw = await AsyncStorage.getItem(key)
  try {
    return parseSavedDrafts(JSON.parse(raw ?? 'null'))
  } catch {
    return new Map()
  }
}

function legacyBackend(key: string, omittedText: Set<string>): DurableDraftRowBackend {
  return {
    read: async () => {
      try {
        return { ok: true, value: savedDraftsValue(await readLegacySlot(key)) }
      } catch {
        return { ok: false }
      }
    },
    write: async (value) => {
      const fitted = fitSavedDrafts(
        value,
        encodeLegacySlot,
        (encoded) => (encoded?.length ?? 0) <= PAGE_STORAGE_MAX_VALUE_CHARS,
        omittedText
      )
      // Page stores can resolve a dropped write; reading back what stuck makes the next save retry it.
      return (
        (await persistMirroredReadBack(key, fitted)) === fitted &&
        fitted === encodeLegacySlot(savedDraftsValue(parseSavedDrafts(value)))
      )
    }
  }
}

// Each load imports the legacy slot (a document on an older build can write it again), store tabs winning, then deletes it.
function deviceStoreBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const store = readPageDeviceStore()
  if (!store?.available()) {
    return legacyBackend(legacyKey, workspace.omittedText)
  }
  const row = deviceStoreDraftBackend(store, workspace.row.key)
  return {
    startEarlyWrite: store.startEarlyWrite,
    read: async () => {
      const [stored, legacy] = await Promise.all([
        row.read(),
        readLegacySlot(legacyKey).catch(() => new Map<string, MobileNativeChatSavedDraft>())
      ])
      if (!stored.ok || legacy.size === 0) {
        return stored
      }
      const merged = new Map([...legacy, ...parseSavedDrafts(stored.value)])
      const value = savedDraftsValue(merged)
      if (await row.write(value)) {
        await persistMirroredReadBack(legacyKey, null)
      }
      return { ok: true, value }
    },
    write: async (value, signal) => {
      const fitted = fitSavedDrafts(value, (next) => next, fitsDeviceStore, workspace.omittedText)
      return (
        (await row.write(fitted, signal)) &&
        JSON.stringify(fitted) === JSON.stringify(savedDraftsValue(parseSavedDrafts(value)))
      )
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
      listedChats: [],
      sessions: new Map(),
      editedTabs: new Set(),
      omittedText: new Set(),
      row: durableDraftRow(durableDraftRowKey('chat', worktreeId, ''), {
        backend: () => deviceStoreBackend(created, legacyKey),
        snapshot: () => snapshot(created),
        saved: () => {
          // A successful write may have left oversized drafts in memory.
          for (const id of created.editedTabs) {
            if (!created.omittedText.has(id)) {
              created.editedTabs.delete(id)
            }
          }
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

/** Unlisted tabs whose chat is listed under another id, with that id. */
function reopenedTabs(
  { listedChats, sessions }: Workspace,
  tabIds: Iterable<string> = sessions.keys()
): Map<string, string> {
  const listed = new Set(listedChats.map((chat) => chat.id))
  const tabOfSession = new Map(listedChats.map((chat) => [chat.sessionId, chat.id]))
  const reopened = new Map<string, string>()
  for (const tabId of tabIds) {
    const current = tabOfSession.get(sessions.get(tabId) ?? '')
    if (current !== undefined && !listed.has(tabId)) {
      reopened.set(tabId, current)
    }
  }
  return reopened
}

function moveReopened(workspace: Workspace): void {
  if (workspace.row.state() === 'pending') {
    return
  }
  const prefix = `${workspace.hostId}\0${workspace.worktreeId}\0`
  const held = (source?.held() ?? [])
    .filter((scope) => scope.startsWith(prefix))
    .map((scope) => scope.slice(prefix.length))
  // `sessions` keeps every tab id seen, for late text; walk it only when there is something to move.
  if (reopenedTabs(workspace, held).size === 0) {
    return
  }
  for (const [from, to] of reopenedTabs(workspace)) {
    source?.move(`${prefix}${from}`, `${prefix}${to}`)
  }
}

function restore(workspace: Workspace, value: unknown): void {
  const saved = parseSavedDrafts(value)
  for (const [tabId, { sessionId }] of saved) {
    // Drafts saved before sessions were kept still name theirs in the host's first tab id.
    const session =
      sessionId ??
      (isStructuredAgentSessionHostTabId(tabId)
        ? tabId.slice(structuredAgentSessionHostTabId('').length)
        : undefined)
    if (session && !workspace.sessions.has(tabId)) {
      workspace.sessions.set(tabId, session)
    }
  }
  const reopened = reopenedTabs(workspace)
  for (const [tabId, draft] of saved) {
    const live = (workspace.retainedTabs?.has(tabId) ?? true) || reopened.has(tabId)
    if (live && !workspace.closedTabs.has(tabId)) {
      source?.restore(`${workspace.hostId}\0${workspace.worktreeId}\0${tabId}`, draft)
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
      const sessionId = workspace.sessions.get(tab.tabId)
      drafts.set(tab.tabId, sessionId ? { sessionId, ...draft } : draft)
    }
  }
  return savedDraftsValue(drafts)
}

/** Restores a workspace's saved chat drafts once per page; later calls wait for that load. */
/** True once the saved drafts are in; a refused read leaves them for a later retry. */
export async function loadMobileNativeChatDrafts(
  hostId: string,
  worktreeId: string
): Promise<boolean> {
  const { row } = workspaceFor(hostId, worktreeId)
  await row.load()
  return row.state() === 'loaded'
}

/** Typing coalesces; clears save at once so a sent draft cannot come back. */
export function saveMobileNativeChatDraft(
  scope: string,
  timing: 'immediate' | 'deferred',
  editedText = false
): void {
  const tab = source ? tabOf(scope) : null
  if (tab) {
    if (editedText) {
      markTextPending(tab.workspace, tab.tabId)
    }
    tab.workspace.row.save(timing, editedText)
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
}

/** Remembers each shown chat's session, so its unsent text is found once the chat returns under another tab id. */
export function recordMobileNativeChatTabSessions(
  hostId: string,
  worktreeId: string,
  tabs: readonly MobileSessionTab[]
): void {
  const { sessions } = workspaceFor(hostId, worktreeId)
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
  chats: readonly MobileNativeChatListedChat[]
): string[] {
  const workspace = workspaceFor(hostId, worktreeId)
  workspace.listedChats = chats
  if (workspace.row.state() === 'pending') {
    // A row that was empty restores nothing, so its load moves what was typed meanwhile.
    void workspace.row.load().then(() => moveReopened(workspace))
    return [...reopenedTabs(workspace).keys()]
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
}

export function closeSavedMobileNativeChatDraft(scope: string): void {
  const tab = tabOf(scope)
  if (tab) {
    if (tab.workspace.row.state() === 'pending') {
      tab.workspace.closedTabs.add(tab.tabId)
    }
    tab.workspace.row.save('immediate')
  }
}

export function persistMobileNativeChatDrafts(
  hostId: string,
  worktreeId: string
): Promise<boolean> {
  return workspaceFor(hostId, worktreeId).row.persist()
}
