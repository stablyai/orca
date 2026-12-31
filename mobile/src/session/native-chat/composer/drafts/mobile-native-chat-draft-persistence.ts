import {
  recoverableChatRow,
  readLegacyChatRow,
  removeLegacyRecovery
} from './mobile-native-chat-recovery-row'
import { workspaceScopedKey } from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import {
  emitPendingInactiveWork,
  onPageAppInactive
} from '../../../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { readPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import { draftConversationsFor } from './mobile-native-chat-draft-tabs'
import { persistMirroredReadBack } from '../../../../storage/mirrored-storage-keys'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import {
  closedTabsToKeep,
  recordDraftConversations,
  rememberSavedConversations,
  reopenedTabs,
  setOpenDraftTabs,
  tabsWithContent,
  withDraftConversation,
  type DraftConversations
} from './mobile-native-chat-draft-conversations'
import {
  decodeLegacySlotRaw,
  fitsLegacyDraftSlot,
  legacyDraftSlotPrimary,
  pruneUnmigratedLegacyDrafts
} from './mobile-native-chat-fallback-draft-slot'
import {
  createPersistedDraftTracker,
  rekeyMovedDrafts,
  type PersistedDraftTracker
} from './mobile-native-chat-persisted-draft-tracker'
import { fitSavedDrafts, unsavedDraftTabs } from './mobile-native-chat-saved-draft-fit'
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
import { draftsNeedAnnotationLoad } from './mobile-native-chat-stored-body'
import {
  deviceStoreDraftBackend,
  durableDraftRow,
  durableDraftRowKey,
  fitsDeviceStore,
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
  // Every scope's saveable draft, or those of `only`; only tab scopes are kept.
  saved: (only?: readonly string[]) => Map<string, MobileNativeChatSavedDraft>
  // Puts back a saved draft unless the tab already holds user input.
  restore: (scope: string, draft: MobileNativeChatSavedDraft, notesScope: string) => void
  // Takes everything unsent from one tab scope to another.
  move: (from: string, to: string) => void
  // What is queued in a tab that was closed waits for a tap.
  pause: (scope: string) => void
  // Every scope `move` could take something from.
  held: () => string[]
}

type Workspace = {
  hostId: string
  worktreeId: string
  row: DurableDraftRow
  // Retirements seen before the load lands; the load must not bring those tabs back.
  retainedTabs: ReadonlySet<string> | null
  closedTabs: Set<string>
  conversations: DraftConversations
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

const fitDraftValue = (value: unknown, fits: (candidate: unknown) => boolean) =>
  fitSavedDrafts(value, (fitted) => fitted, fits).encoded

async function writeTrackedDraftRow(
  workspace: Workspace,
  row: DurableDraftRowBackend,
  fits: (candidate: unknown) => boolean,
  value: unknown,
  signal: AbortSignal | undefined,
  reconcileBeforeFit: boolean,
  legacyKey?: string
): Promise<boolean> {
  const clearedText = workspace.tracker.snapshotClearedText()
  if (workspace.tracker.hasUnconfirmedWrite() && reconcileBeforeFit) {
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
  const unmigrated = legacyKey ? workspace.unmigratedLegacy : undefined
  const { encoded, kept, omittedText, unsavedTabs } = fitSavedDrafts(value, (f) => f, fits, {
    persisted: workspace.tracker.current(),
    ...(unmigrated ? { unmigratedLegacy: workspace.tracker.rekey(unmigrated) } : {}),
    clearedText: workspace.tracker.clearedTabsFor(clearedText, unmigrated)
  })
  const ok = await row.write(encoded, signal)
  if (ok && workspace.tracker.commit(seq, kept, clearedText.seq, unmigrated)) {
    recordCommittedFit(workspace, omittedText, unsavedTabs)
    if (legacyKey) {
      await pruneUnmigratedLegacyDrafts(workspace, legacyKey, seq, value, kept, clearedText)
    }
  } else if (!ok) {
    workspace.tracker.markAmbiguous(seq)
    if (seq === workspace.tracker.writeSeq()) {
      syncUnsavedFromLive(workspace, snapshot(workspace), hadUnconfirmedWrite)
    }
  }
  return ok
}

function legacyBackend(key: string, workspace: Workspace): DurableDraftRowBackend {
  const row = recoverableChatRow(
    workspace,
    'drafts',
    legacyDraftSlotPrimary(key),
    null,
    fitDraftValue,
    fitsLegacyDraftSlot
  )
  return {
    read: async () => {
      const result = await row.read()
      if (!result.ok) {
        return result
      }
      const drafts = parseSavedDrafts(result.value)
      workspace.tracker.resetFromRead(drafts)
      return { ok: true, value: savedDraftsValue(drafts) }
    },
    write: (value, signal) =>
      writeTrackedDraftRow(workspace, row, fitsLegacyDraftSlot, value, signal, true)
  }
}

// Each load imports the legacy slot (a document on an older build can write it again), store tabs winning, then deletes it.
function deviceStoreBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const store = readPageDeviceStore()
  if (!store?.available()) {
    return legacyBackend(legacyKey, workspace)
  }
  const key = durableDraftRowKey('chat', workspace.worktreeId, '')
  const row = recoverableChatRow(
    workspace,
    'drafts',
    deviceStoreDraftBackend(store, key),
    store,
    fitDraftValue
  )
  return {
    startEarlyWrite: (_, write) => store.startEarlyWrite?.(key, write),
    read: async () => {
      const [stored, legacy] = await Promise.all([
        row.read(),
        readLegacyChatRow(workspace, 'drafts', legacyKey)
          .then((raw) => parseSavedDrafts(decodeLegacySlotRaw(raw)))
          .catch(() => new Map<string, MobileNativeChatSavedDraft>())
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
      const migrated = (await row.write(value)) && (await removeLegacyRecovery(workspace, 'drafts'))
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
    write: (value, signal) =>
      writeTrackedDraftRow(
        workspace,
        row,
        fitsDeviceStore,
        value,
        signal,
        !fitsDeviceStore(value),
        legacyKey
      )
  }
}

function draftBackend(workspace: Workspace, legacyKey: string): DurableDraftRowBackend {
  const backend = deviceStoreBackend(workspace, legacyKey)
  return {
    ...backend,
    read: async () => {
      const result = await backend.read()
      // A save can initiate this read too. Do not start a restored hold before its notes load.
      if (
        result.ok &&
        result.value &&
        draftsNeedAnnotationLoad(parseSavedDrafts(result.value).values()) &&
        !(await loadMobileNativeChatAnnotations(workspace.hostId, workspace.worktreeId))
      ) {
        return { ok: false }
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
      conversations: draftConversationsFor(hostId, worktreeId),
      editedTabs: new Set(),
      omittedText: new Set(),
      committedUnsaved: new Set(),
      snapshotClearSeq: 0,
      tracker: createPersistedDraftTracker(),
      unmigratedLegacy: null,
      legacyPruneChain: Promise.resolve(),
      // The native launcher can seed chats for multiple paired hosts in one process.
      row: durableDraftRow(legacyKey, {
        backend: () => draftBackend(created, legacyKey),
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
          markAnnotationTransfer(hostId, worktreeId, false)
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

function heldTabs({ hostId, worktreeId }: Workspace): string[] {
  const prefix = `${hostId}\0${worktreeId}\0`
  return (source?.held() ?? [])
    .filter((scope) => scope.startsWith(prefix))
    .map((scope) => scope.slice(prefix.length))
}

function moveReopened(workspace: Workspace): void {
  if (workspace.row.state() === 'pending') {
    return
  }
  const prefix = `${workspace.hostId}\0${workspace.worktreeId}\0`
  // `sessions` keeps every tab id seen, for late text; walk it only when there is something to move.
  if (reopenedTabs(workspace.conversations, heldTabs(workspace)).size === 0) {
    return
  }
  const moved = reopenedTabs(workspace.conversations)
  workspace.tracker.moveTabs(moved)
  const allMoved = workspace.tracker.movedTabs()
  workspace.omittedText = rekeyTabIds(allMoved, workspace.omittedText)
  workspace.committedUnsaved = rekeyTabIds(allMoved, workspace.committedUnsaved)
  rekeyWorkspaceUnsavedDrafts(workspace.hostId, workspace.worktreeId, allMoved)
  for (const [from, to] of moved) {
    if (workspace.conversations.closedAt.delete(from)) {
      source?.pause(`${prefix}${from}`)
    }
    source?.move(`${prefix}${from}`, `${prefix}${to}`)
  }
}

function restore(workspace: Workspace, value: unknown): void {
  const saved = parseSavedDrafts(value)
  rememberSavedConversations(workspace.conversations, saved)
  const reopened = reopenedTabs(workspace.conversations)
  const prefix = `${workspace.hostId}\0${workspace.worktreeId}\0`
  const listed = workspace.retainedTabs
  // Before the first list, nothing says a tab has gone.
  const gone = (id: string) => !listed?.has(id) && !reopened.has(id)
  const kept = listed
    ? closedTabsToKeep(workspace.conversations, tabsWithContent(saved).filter(gone))
    : []
  for (const [tabId, draft] of saved) {
    const live = !listed || listed.has(tabId) || reopened.has(tabId) || kept.includes(tabId)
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

function liveDrafts(workspace: Workspace, only?: readonly string[]) {
  const drafts = new Map<string, MobileNativeChatSavedDraft>()
  for (const [scope, draft] of source?.saved(only) ?? []) {
    const tab = tabOf(scope)
    if (tab?.workspace === workspace) {
      drafts.set(tab.tabId, withDraftConversation(workspace.conversations, tab.tabId, draft))
    }
  }
  return drafts
}

function snapshot(workspace: Workspace): unknown {
  workspace.snapshotClearSeq = workspace.tracker.snapshotClearedText().seq
  return savedDraftsValue(liveDrafts(workspace))
}

/** True once the saved drafts are in; a refused read leaves them for a later retry. */
export async function loadMobileNativeChatDrafts(hostId: string, worktreeId: string) {
  const { row } = workspaceFor(hostId, worktreeId)
  await Promise.all([row.load(), loadMobileNativeChatAnnotations(hostId, worktreeId)])
  return row.state() === 'loaded'
}

/** Typing coalesces; clears save at once so a sent draft cannot come back. */
export function saveMobileNativeChatDraft(
  scope: string,
  timing: 'immediate' | 'deferred',
  editedText = false,
  clearedText = false,
  transferring = false
): void {
  const tab = source ? tabOf(scope) : null
  if (tab) {
    if (clearedText) {
      tab.workspace.tracker.markTextCleared(tab.tabId)
    }
    if (editedText) {
      markTextPending(tab.workspace, tab.tabId)
    }
    if (transferring) {
      markAnnotationTransfer(tab.workspace.hostId, tab.workspace.worktreeId, true)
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
  await flushMobileNativeChatAnnotationsSave(scope)
  return row.state() === 'loaded' && tracker.confirmedDraft(tab.tabId, expectedText)
}

/** Remembers each shown chat's session, so its unsent text is found once the chat returns under another tab id. */
export function recordMobileNativeChatTabSessions(
  hostId: string,
  worktreeId: string,
  tabs: readonly MobileSessionTab[]
): void {
  recordDraftConversations(workspaceFor(hostId, worktreeId).conversations, tabs)
}

/** The closed tabs whose unsent text waits, leaving alone those the phone itself (`own`) still shows. */
function closedTabsHolding(workspace: Workspace, own: readonly string[]): string[] {
  const gone = heldTabs(workspace).filter(
    (id) => !workspace.conversations.openTabs.has(id) && !own.includes(id)
  )
  const scopes = gone.map((id) => `${workspace.hostId}\0${workspace.worktreeId}\0${id}`)
  return closedTabsToKeep(workspace.conversations, tabsWithContent(liveDrafts(workspace, scopes)))
}

/** Gives reopened chats what was unsent under their old tab ids; returns the closed tabs whose text still waits. */
export function moveReopenedMobileNativeChatDrafts(
  hostId: string,
  worktreeId: string,
  listedTabs: readonly MobileSessionTab[],
  shownTabIds: readonly string[]
): string[] {
  const workspace = workspaceFor(hostId, worktreeId)
  const back = listedTabs.filter((tab) => workspace.conversations.closedAt.has(tab.id))
  back.forEach((tab) => source?.pause(`${hostId}\0${worktreeId}\0${tab.id}`))
  setOpenDraftTabs(workspace.conversations, listedTabs)
  if (workspace.row.state() === 'pending') {
    // A row that was empty restores nothing, so its load moves what was typed meanwhile.
    void workspace.row.load().then(() => moveReopened(workspace))
    const back = [...reopenedTabs(workspace.conversations).keys()]
    return back.concat(closedTabsHolding(workspace, back.concat(shownTabIds)))
  }
  moveReopened(workspace)
  return closedTabsHolding(workspace, shownTabIds)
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
  retainSavedMobileNativeChatAnnotations(hostId, worktreeId, tabIds)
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
  closeSavedMobileNativeChatAnnotations(scope)
}

/** The saved draft must not come back: typed over before it loaded, then sent or cleared, or its tab was
 *  `closedHere` by the user. True once its computer lists the tabs without it. */
export function giveUpSavedMobileNativeChatDraft(scope: string, closedHere = false): boolean {
  const { tabId = '', workspace } = tabOf(scope) ?? {}
  const gone =
    !!workspace?.conversations.openTabs.size && !workspace.conversations.openTabs.has(tabId)
  if (closedHere) {
    workspace?.conversations.closedHere.set(tabId, gone)
  } else if (workspace?.row.state() === 'pending') {
    workspace.closedTabs.add(tabId)
  }
  return gone
}
