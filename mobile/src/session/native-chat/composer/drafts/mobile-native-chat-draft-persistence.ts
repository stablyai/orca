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
import { isKeptUnsentTabId } from './mobile-kept-unsent-tab-id'
import { encodeLegacySlot, readLegacySlot } from './mobile-native-chat-fallback-draft-slot'
import {
  createPersistedDraftTracker,
  rekeyMovedDrafts,
  type ClearedTextSnapshot,
  type PersistedDraftTracker
} from './mobile-native-chat-persisted-draft-tracker'
import {
  fitSavedDrafts,
  remainingUnmigratedLegacyDrafts,
  unsavedDraftTabs
} from './mobile-native-chat-saved-draft-fit'
import {
  addWorkspaceUnsavedDrafts,
  clearWorkspaceUnsavedDraft,
  rekeyTabIds,
  rekeyWorkspaceUnsavedDrafts,
  retainWorkspaceUnsavedDrafts,
  setWorkspaceUnsavedDrafts
} from './mobile-native-chat-unsaved-drafts'
import {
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
  committedUnsaved: Set<string>
  snapshotClearSeq: number
  tracker: PersistedDraftTracker
  unmigratedLegacy: Map<string, MobileNativeChatSavedDraft> | null
  legacyPruneChain: Promise<void>
}

const workspaces = new Map<string, Workspace>()
// Set by the draft store when it loads; nothing is read or saved before then.
let source: MobileNativeChatDraftSource | null = null

function recordCommittedFit(
  workspace: Workspace,
  omittedText: ReadonlySet<string>,
  unsavedTabs: ReadonlySet<string>
): void {
  const moved = workspace.tracker.movedTabs()
  workspace.omittedText = rekeyTabIds(moved, omittedText)
  workspace.committedUnsaved = rekeyTabIds(moved, unsavedTabs)
  addWorkspaceUnsavedDrafts(workspace.hostId, workspace.worktreeId, workspace.committedUnsaved)
}

function syncUnsavedFromLive(
  workspace: Workspace,
  value: unknown,
  storageUnconfirmed: boolean
): void {
  const live = rekeyMovedDrafts(workspace.tracker.movedTabs(), parseSavedDrafts(value))
  const confirmed = storageUnconfirmed
    ? new Map<string, MobileNativeChatSavedDraft>()
    : workspace.tracker.current()
  const next = unsavedDraftTabs(live, confirmed)
  if (!storageUnconfirmed) {
    workspace.committedUnsaved = next
  }
  setWorkspaceUnsavedDrafts(workspace.hostId, workspace.worktreeId, next)
}

export function setMobileNativeChatDraftSource(next: MobileNativeChatDraftSource): void {
  source = next
}

function pruneUnmigratedLegacy(
  workspace: Workspace,
  legacyKey: string,
  seq: number,
  value: unknown,
  kept: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  clearedText: ClearedTextSnapshot
): Promise<void> {
  if (!workspace.unmigratedLegacy) {
    return Promise.resolve()
  }
  const run = async (): Promise<void> => {
    if (!workspace.unmigratedLegacy || !workspace.tracker.isCurrentCommit(seq)) {
      return
    }
    const remaining = remainingUnmigratedLegacyDrafts(
      workspace.unmigratedLegacy,
      workspace.tracker.movedTabs(),
      value,
      kept,
      clearedText
    )
    const nextLegacy = encodeLegacySlot(savedDraftsValue(remaining))
    try {
      if (
        (await persistMirroredReadBack(legacyKey, nextLegacy)) === nextLegacy &&
        workspace.tracker.isCurrentCommit(seq)
      ) {
        workspace.unmigratedLegacy = remaining.size > 0 ? remaining : null
        workspace.tracker.clearObservedClears(clearedText.seq)
      }
    } catch {
      // Retry legacy cleanup on the next successful device-store save.
    }
  }
  workspace.legacyPruneChain = workspace.legacyPruneChain.then(run, run)
  return workspace.legacyPruneChain
}

function legacyBackend(key: string, workspace: Workspace): DurableDraftRowBackend {
  return {
    read: async () => {
      try {
        const drafts = await readLegacySlot(key)
        workspace.tracker.resetFromRead(drafts)
        return { ok: true, value: savedDraftsValue(drafts) }
      } catch {
        return { ok: false }
      }
    },
    write: async (value) => {
      const clearedText = workspace.tracker.snapshotClearedText()
      if (workspace.tracker.hasUnconfirmedWrite()) {
        const readAtSeq = workspace.tracker.writeSeq()
        try {
          workspace.tracker.reconcile(readAtSeq, await readLegacySlot(key))
        } catch {
          if (readAtSeq === workspace.tracker.writeSeq()) {
            syncUnsavedFromLive(workspace, snapshot(workspace), true)
          }
          return false
        }
      }
      const hadUnconfirmedWrite = workspace.tracker.hasUnconfirmedWrite()
      const seq = workspace.tracker.beginWrite()
      const { encoded, kept, omittedText, unsavedTabs } = fitSavedDrafts(
        value,
        encodeLegacySlot,
        (candidate) => (candidate?.length ?? 0) <= PAGE_STORAGE_MAX_VALUE_CHARS,
        {
          persisted: workspace.tracker.current(),
          clearedText: workspace.tracker.clearedTabsFor(clearedText)
        }
      )
      // Page stores can resolve a dropped write; reading back what stuck makes the next save retry it.
      const ok = await persistMirroredReadBack(key, encoded).then(
        (stored) => stored === encoded,
        () => false
      )
      if (ok) {
        if (workspace.tracker.commit(seq, kept, clearedText.seq)) {
          recordCommittedFit(workspace, omittedText, unsavedTabs)
        }
      } else {
        workspace.tracker.markAmbiguous(seq)
        if (seq === workspace.tracker.writeSeq()) {
          syncUnsavedFromLive(workspace, snapshot(workspace), hadUnconfirmedWrite)
        }
      }
      return ok
    }
  }
}

// Each load imports the legacy slot (a document on an older build can write it again), store tabs winning, then deletes it.
function deviceStoreBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const store = readPageDeviceStore()
  if (!store?.available()) {
    return legacyBackend(legacyKey, workspace)
  }
  const row = deviceStoreDraftBackend(store, durableDraftRowKey('chat', workspace.worktreeId, ''))
  return {
    startEarlyWrite: store.startEarlyWrite,
    read: async () => {
      const [stored, legacy] = await Promise.all([
        row.read(),
        readLegacySlot(legacyKey).catch(() => new Map<string, MobileNativeChatSavedDraft>())
      ])
      if (!stored.ok) {
        return stored
      }
      const storedDrafts = parseSavedDrafts(stored.value)
      if (legacy.size === 0) {
        workspace.tracker.resetFromRead(storedDrafts)
        return stored
      }
      const merged = new Map([...legacy, ...storedDrafts])
      const value = savedDraftsValue(merged)
      workspace.tracker.resetFromRead(storedDrafts)
      const seq = workspace.tracker.beginWrite()
      const migrated = await row.write(value)
      if (migrated) {
        await persistMirroredReadBack(legacyKey, null)
        workspace.unmigratedLegacy = null
        workspace.tracker.commit(seq, merged)
      } else {
        workspace.unmigratedLegacy = new Map(
          [...legacy].filter(([tabId]) => !storedDrafts.has(tabId))
        )
        workspace.tracker.markAmbiguous(seq)
      }
      return { ok: true, value }
    },
    write: async (value, signal) => {
      const clearedText = workspace.tracker.snapshotClearedText()
      // Reconcile the durable row before an over-cap replacement if any earlier write is unconfirmed.
      if (workspace.tracker.hasUnconfirmedWrite() && !fitsDeviceStore(value)) {
        const readAtSeq = workspace.tracker.writeSeq()
        const live = await row.read()
        if (!live.ok) {
          if (readAtSeq === workspace.tracker.writeSeq()) {
            syncUnsavedFromLive(workspace, snapshot(workspace), true)
          }
          return false
        }
        workspace.tracker.reconcile(readAtSeq, parseSavedDrafts(live.value))
      }
      const hadUnconfirmedWrite = workspace.tracker.hasUnconfirmedWrite()
      const seq = workspace.tracker.beginWrite()
      const unmigratedLegacy = workspace.unmigratedLegacy
        ? workspace.tracker.rekey(workspace.unmigratedLegacy)
        : undefined
      const { encoded, kept, omittedText, unsavedTabs } = fitSavedDrafts(
        value,
        (fitted) => fitted,
        fitsDeviceStore,
        {
          persisted: workspace.tracker.current(),
          unmigratedLegacy,
          clearedText: workspace.tracker.clearedTabsFor(clearedText, workspace.unmigratedLegacy)
        }
      )
      const ok = await row.write(encoded, signal)
      if (ok && workspace.tracker.commit(seq, kept, clearedText.seq, workspace.unmigratedLegacy)) {
        recordCommittedFit(workspace, omittedText, unsavedTabs)
        await pruneUnmigratedLegacy(workspace, legacyKey, seq, value, kept, clearedText)
      } else if (!ok) {
        workspace.tracker.markAmbiguous(seq)
        if (seq === workspace.tracker.writeSeq()) {
          syncUnsavedFromLive(workspace, snapshot(workspace), hadUnconfirmedWrite)
        }
      }
      return ok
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
      committedUnsaved: new Set(),
      snapshotClearSeq: 0,
      tracker: createPersistedDraftTracker(),
      unmigratedLegacy: null,
      legacyPruneChain: Promise.resolve(),
      // The native launcher can seed chats for multiple paired hosts in one process.
      row: durableDraftRow(legacyKey, {
        backend: () => deviceStoreBackend(created, legacyKey),
        snapshot: () => snapshot(created),
        needsWrite: () =>
          created.tracker.needsClearWrite(created.omittedText, created.unmigratedLegacy),
        saved: (unchanged) => {
          if (unchanged) {
            created.tracker.clearObservedClears(
              created.snapshotClearSeq,
              created.omittedText,
              created.unmigratedLegacy
            )
            if (!created.tracker.hasUnconfirmedWrite()) {
              syncUnsavedFromLive(created, snapshot(created), false)
            }
          } else {
            setWorkspaceUnsavedDrafts(
              created.hostId,
              created.worktreeId,
              rekeyTabIds(created.tracker.movedTabs(), created.committedUnsaved)
            )
          }
          // A successful write may have left oversized drafts in memory.
          for (const id of created.editedTabs) {
            if (!created.omittedText.has(id)) {
              created.editedTabs.delete(id)
            }
          }
        },
        readFailed: () => syncUnsavedFromLive(created, snapshot(created), true),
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
  const moved = reopenedTabs(workspace)
  workspace.tracker.moveTabs(moved)
  const allMoved = workspace.tracker.movedTabs()
  workspace.omittedText = rekeyTabIds(allMoved, workspace.omittedText)
  workspace.committedUnsaved = rekeyTabIds(allMoved, workspace.committedUnsaved)
  rekeyWorkspaceUnsavedDrafts(workspace.hostId, workspace.worktreeId, allMoved)
  for (const [from, to] of moved) {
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
    const live =
      (workspace.retainedTabs?.has(tabId) ?? true) ||
      reopened.has(tabId) ||
      isKeptUnsentTabId(tabId)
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
  workspace.snapshotClearSeq = workspace.tracker.snapshotClearedText().seq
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

/** True once the saved drafts are in; a refused read leaves them for a later retry. */
export async function loadMobileNativeChatDrafts(hostId: string, worktreeId: string) {
  const { row } = workspaceFor(hostId, worktreeId)
  await row.load()
  return row.state() === 'loaded'
}

/** Typing coalesces; clears save at once so a sent draft cannot come back. */
export function saveMobileNativeChatDraft(
  scope: string,
  timing: 'immediate' | 'deferred',
  editedText = false,
  clearedText = false
): void {
  const tab = source ? tabOf(scope) : null
  if (tab) {
    if (clearedText) {
      tab.workspace.tracker.markTextCleared(tab.tabId)
    }
    if (editedText) {
      markTextPending(tab.workspace, tab.tabId)
    }
    tab.workspace.row.save(timing, true)
  }
}

/** Flushes a seeded draft to durable storage before navigating to a separate session document; true once persisted. */
export async function flushMobileNativeChatDraftSave(scope: string, expectedText?: string) {
  const tab = source ? tabOf(scope) : null
  if (!tab) {
    return false
  }
  const { row, tracker } = tab.workspace
  row.save('immediate')
  await row.load()
  return row.state() === 'loaded' && tracker.confirmedDraft(tab.tabId, expectedText)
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
  const retained = new Set(tabIds)
  if (workspace.row.state() === 'pending') {
    workspace.retainedTabs = retained
  }
  retainWorkspaceUnsavedDrafts(hostId, worktreeId, retained)
  workspace.row.save('immediate')
}

export function closeSavedMobileNativeChatDraft(scope: string): void {
  const tab = tabOf(scope)
  if (tab) {
    tab.workspace.tracker.markTextCleared(tab.tabId)
    clearWorkspaceUnsavedDraft(tab.workspace.hostId, tab.workspace.worktreeId, tab.tabId)
    if (tab.workspace.row.state() === 'pending') {
      tab.workspace.closedTabs.add(tab.tabId)
    }
    tab.workspace.row.save('immediate')
  }
}
