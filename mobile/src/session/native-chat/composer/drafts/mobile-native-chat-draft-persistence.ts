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
  createPersistedDraftTracker,
  fitSavedDrafts,
  parseSavedDrafts,
  remainingUnmigratedLegacyDrafts,
  savedDraftsValue,
  type MobileNativeChatSavedDraft,
  type PersistedDraftTracker
} from './mobile-native-chat-saved-drafts'
import {
  decodeGzipJsonBytes,
  gzipJsonStringWithinCap
} from '../../../../device-store/device-store-value-codec'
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
// Valid JSON never starts with 'gz14:'; values over the 16k char cap pack gzip bytes at 14 bits/char in U+4E00..U+8DFF while smaller values stay plain JSON.
const LEGACY_COMPRESSED_PREFIX = 'gz14:'
const PACK14_BASE = 0x4e00
const PACK14_MASK = 0x3fff
const LEGACY_MAX_PACKED_BYTES = Math.floor((PAGE_STORAGE_MAX_VALUE_CHARS * 14) / 8)
const LEGACY_MAX_INFLATED_BYTES = 512 * 1024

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
  tracker: PersistedDraftTracker
  unmigratedLegacy: Map<string, MobileNativeChatSavedDraft> | null
  legacyPruneChain: Promise<void>
}

const workspaces = new Map<string, Workspace>()
// Set by the draft store when it loads; nothing is read or saved before then.
let source: MobileNativeChatDraftSource | null = null

export function setMobileNativeChatDraftSource(next: MobileNativeChatDraftSource): void {
  source = next
}

function encodeBytes14(bytes: Uint8Array): string {
  const out: string[] = []
  let bits = 0
  let bitCount = 0
  for (let index = 0; index < bytes.length; index += 1) {
    bits = (bits << 8) | bytes[index]!
    bitCount += 8
    if (bitCount >= 14) {
      bitCount -= 14
      out.push(String.fromCharCode(PACK14_BASE + (bits >>> bitCount)))
      bits &= (1 << bitCount) - 1
    }
  }
  if (bitCount > 0) {
    out.push(String.fromCharCode(PACK14_BASE + ((bits << (14 - bitCount)) & PACK14_MASK)))
  }
  return out.join('')
}

function decodeBytes14(packed: string, byteLength: number): Uint8Array | null {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > LEGACY_MAX_PACKED_BYTES) {
    return null
  }
  if (packed.length !== Math.ceil((byteLength * 8) / 14)) {
    return null
  }
  const out = new Uint8Array(byteLength)
  let bits = 0
  let bitCount = 0
  let offset = 0
  for (let index = 0; index < packed.length; index += 1) {
    const chunk = packed.charCodeAt(index) - PACK14_BASE
    if (chunk < 0 || chunk > PACK14_MASK) {
      return null
    }
    bits = (bits << 14) | chunk
    bitCount += 14
    while (bitCount >= 8 && offset < byteLength) {
      bitCount -= 8
      out[offset] = (bits >>> bitCount) & 0xff
      bits &= (1 << bitCount) - 1
      offset += 1
    }
  }
  return offset === byteLength && bits === 0 ? out : null
}

const encodeLegacySlot = (value: unknown): string | null => {
  if (value === null) {
    return null
  }
  const json = JSON.stringify(value)
  if (json.length <= PAGE_STORAGE_MAX_VALUE_CHARS) {
    return json
  }
  // Enforce the same inflated byte budget as the reader so a saved slot never vanishes on reopen.
  const gzipped = gzipJsonStringWithinCap(json, LEGACY_MAX_INFLATED_BYTES, 6)
  if (!gzipped) {
    return json
  }
  const compressed = `${LEGACY_COMPRESSED_PREFIX}${gzipped.length}:${encodeBytes14(gzipped)}`
  return compressed.length < json.length ? compressed : json
}

async function readLegacySlot(key: string): Promise<Map<string, MobileNativeChatSavedDraft>> {
  const raw = await AsyncStorage.getItem(key)
  if (!raw) {
    return new Map()
  }
  if (raw.startsWith(LEGACY_COMPRESSED_PREFIX)) {
    const sep = raw.indexOf(':', LEGACY_COMPRESSED_PREFIX.length)
    const lengthText = sep === -1 ? '' : raw.slice(LEGACY_COMPRESSED_PREFIX.length, sep)
    if (!/^\d{1,5}$/.test(lengthText)) {
      return new Map()
    }
    const bytes = decodeBytes14(raw.slice(sep + 1), Number(lengthText))
    return bytes
      ? parseSavedDrafts(decodeGzipJsonBytes(bytes, LEGACY_MAX_INFLATED_BYTES))
      : new Map()
  }
  try {
    return parseSavedDrafts(JSON.parse(raw))
  } catch {
    return new Map()
  }
}

function pruneUnmigratedLegacy(
  workspace: Workspace,
  legacyKey: string,
  seq: number,
  value: unknown,
  kept: ReadonlyMap<string, MobileNativeChatSavedDraft>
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
      kept
    )
    const nextLegacy = encodeLegacySlot(savedDraftsValue(remaining))
    try {
      if (
        (await persistMirroredReadBack(legacyKey, nextLegacy)) === nextLegacy &&
        workspace.tracker.isCurrentCommit(seq)
      ) {
        workspace.unmigratedLegacy = remaining.size > 0 ? remaining : null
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
      if (workspace.tracker.hasAmbiguousWrite()) {
        const readAtSeq = workspace.tracker.writeSeq()
        try {
          workspace.tracker.reconcile(readAtSeq, await readLegacySlot(key))
        } catch {
          return false
        }
      }
      const seq = workspace.tracker.beginWrite()
      const { encoded, kept } = fitSavedDrafts(
        value,
        encodeLegacySlot,
        (candidate) => (candidate?.length ?? 0) <= PAGE_STORAGE_MAX_VALUE_CHARS,
        workspace.omittedText,
        workspace.tracker.current()
      )
      // Page stores can resolve a dropped write; reading back what stuck makes the next save retry it.
      let ok = false
      try {
        ok = (await persistMirroredReadBack(key, encoded)) === encoded
      } catch {
        workspace.tracker.markAmbiguous(seq)
        return false
      }
      if (ok) {
        workspace.tracker.commit(seq, kept)
      } else {
        workspace.tracker.markAmbiguous(seq)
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
  const row = deviceStoreDraftBackend(store, workspace.row.key)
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
      const seq = workspace.tracker.beginWrite()
      const migrated = await row.write(value)
      if (migrated) {
        await persistMirroredReadBack(legacyKey, null)
        workspace.unmigratedLegacy = null
        workspace.tracker.commit(seq, merged)
      } else {
        const legacyOnly = [...legacy].filter(([tabId]) => !storedDrafts.has(tabId))
        workspace.unmigratedLegacy = new Map(legacyOnly)
        // Rank already-durable device-store drafts ahead of unmigrated legacy entries.
        workspace.tracker.resetFromRead(new Map([...storedDrafts, ...legacyOnly]))
        workspace.tracker.markAmbiguous(seq)
      }
      return { ok: true, value }
    },
    write: async (value, signal) => {
      // Reconcile the durable row before an over-cap replacement if an earlier write reply was lost.
      if (workspace.tracker.hasAmbiguousWrite() && !fitsDeviceStore(value)) {
        const readAtSeq = workspace.tracker.writeSeq()
        const live = await row.read()
        if (!live.ok) {
          return false
        }
        const liveDrafts = parseSavedDrafts(live.value)
        const reconciled = workspace.unmigratedLegacy
          ? new Map([
              ...liveDrafts,
              ...[...workspace.unmigratedLegacy].filter(([tabId]) => !liveDrafts.has(tabId))
            ])
          : liveDrafts
        workspace.tracker.reconcile(readAtSeq, reconciled)
      }
      const seq = workspace.tracker.beginWrite()
      const { encoded, kept } = fitSavedDrafts(
        value,
        (fitted) => fitted,
        fitsDeviceStore,
        workspace.omittedText,
        workspace.tracker.current()
      )
      const ok = await row.write(encoded, signal)
      if (ok) {
        if (workspace.tracker.commit(seq, kept)) {
          await pruneUnmigratedLegacy(workspace, legacyKey, seq, value, kept)
        }
      } else {
        workspace.tracker.markAmbiguous(seq)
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
      tracker: createPersistedDraftTracker(),
      unmigratedLegacy: null,
      legacyPruneChain: Promise.resolve(),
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
  const moved = reopenedTabs(workspace)
  workspace.tracker.moveTabs(moved)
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
