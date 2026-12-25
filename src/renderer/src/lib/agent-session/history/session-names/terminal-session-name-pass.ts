import {
  isAiVaultAgent,
  type AiVaultAgent
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { AppState } from '@/store/types'
import {
  collectAgentPaneConversations,
  findLastTabWithId,
  type AgentPaneConversation
} from '../../identity/pane-agent-conversations'
import type { AgentPaneConversationIndex } from '../../identity/pane-agent-conversation-index'
import {
  batchTerminalSessionNameWrites,
  forgetTerminalSessionNames,
  getTerminalSessionNameEntry,
  hasTerminalSessionNames,
  normalizeTerminalSessionName,
  refreshTerminalSessionNames,
  saveTerminalSessionName,
  terminalSessionNameEntries,
  terminalSessionNameKey
} from './terminal-session-names'
import {
  LOCAL_TAB_NAME_WRITE_GRACE_MS,
  bindingOf,
  deferredByTabId,
  lastSeenByTabId,
  localNameWriteByTabId,
  namesClearedBy,
  pendingHostRenameByTabId,
  renamedFromByTabId,
  replaceLastSeen,
  tabIsOpen,
  type Binding,
  type SeenTabName
} from './terminal-session-name-state'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'

export type TerminalSessionNamePassResult = {
  /** Some tab's host was not known yet; owner changes should trigger another pass. */
  hostSkipped: boolean
  /** When a write held back by the grace window becomes due, if any. */
  recheckAt: number | null
  /** Tabs whose pane moved to another session: that session's saved name, or null for none. */
  retitles: { tabId: string; title: string | null }[]
}

function tabsNamed(state: AppState): boolean {
  for (const tabs of ownWorkspaceValues(state.tabsByWorktree)) {
    if (tabs.some((tab) => normalizeTerminalSessionName(tab.customTitle))) {
      return true
    }
  }
  return false
}

/** Settles what tabs showed during a grace window once it ends, for tabs that closed meanwhile.
 *  An open tab is looked at again by the pass itself. */
function settleDeferredOfClosedTabs(
  state: AppState,
  now: number,
  result: TerminalSessionNamePassResult
): void {
  for (const [tabId, deferred] of deferredByTabId) {
    if (tabIsOpen(state, tabId)) {
      continue
    }
    if (now < deferred.due) {
      result.recheckAt = Math.min(result.recheckAt ?? deferred.due, deferred.due)
      continue
    }
    deferredByTabId.delete(tabId)
    const entry = getTerminalSessionNameEntry(deferred.executionHostId, deferred.sessionId)
    // Not a stale echo of what this client's renames replaced, and only the tab's own name (one
    // moved to another tab since stays with it), or a new name where none is saved.
    if (
      deferred.replacedNames.includes(deferred.name) ||
      (entry ? entry.tabId !== tabId : !deferred.name)
    ) {
      continue
    }
    if (deferred.name) {
      saveTerminalSessionName({
        executionHostId: deferred.executionHostId,
        sessionId: deferred.sessionId,
        agent: deferred.agent,
        tabId,
        title: deferred.name
      })
    } else {
      const key = terminalSessionNameKey(deferred.executionHostId, deferred.sessionId)
      forgetTerminalSessionNames([{ key, ownerTabId: tabId }])
    }
  }
}

/** Names that reach tabs without a rename here: a session id reported after the rename, and
 *  renames or clears from main, a phone or another client. `onlyTabIds` limits the pass to tabs
 *  that are closing, leaving what it remembers about every other tab for the next full pass. */
export function reconcileTerminalSessionNames(
  state: AppState,
  now = Date.now(),
  options: TerminalSessionNamePassOptions = {}
): TerminalSessionNamePassResult {
  return batchTerminalSessionNameWrites(() => reconcileNames(state, now, options))
}

type TerminalSessionNamePassOptions = {
  onlyTabIds?: ReadonlySet<string>
  index?: AgentPaneConversationIndex<AiVaultAgent>
}

function sessionSwapped(previous: { key: string; paneKey: string }, binding: Binding): boolean {
  return previous.paneKey === binding.paneKey && previous.key !== binding.key
}

/** `/clear` or `/resume` swapped the pane's session: the tab takes the new session's saved name, and
 *  its old name stays saved with the old one. False when no swap moved the tab's own name. */
function followSwappedSession(
  tabId: string,
  binding: Binding,
  name: string,
  previous: SeenTabName | undefined,
  now: number,
  result: TerminalSessionNamePassResult
): boolean {
  if (!previous || !sessionSwapped(previous, binding)) {
    return false
  }
  refreshTerminalSessionNames()
  const saved = terminalSessionNameEntries()
  const next = saved.get(binding.key)?.title ?? ''
  const own = (previous.own && previous.name === name) || saved.get(previous.key)?.title === name
  if (name ? !own : !next) {
    return false
  }
  if (next !== name) {
    // Holds later passes off the old name until the tab shows this one.
    localNameWriteByTabId.set(tabId, {
      at: now,
      name: next,
      replacedNames: [name],
      followed: { key: binding.key, paneKey: binding.paneKey }
    })
    // Main may not apply it: look again once the window ends.
    const due = now + LOCAL_TAB_NAME_WRITE_GRACE_MS
    result.recheckAt = Math.min(result.recheckAt ?? due, due)
    result.retitles.push({ tabId, title: next || null })
  }
  return true
}

/** Remembers the old session until the tab's name catches up, so a later pass still sees the swap. */
function keepUnsettledSwap(
  seen: Map<string, SeenTabName>,
  tabId: string,
  previous: SeenTabName | undefined,
  binding: Binding
): void {
  if (previous && sessionSwapped(previous, binding)) {
    seen.set(tabId, previous)
  }
}

/** A name stays its session's own while the tab still shows it, whatever other windows save since. */
function markOwnNames(seen: ReadonlyMap<string, SeenTabName>): void {
  for (const [tabId, shown] of seen) {
    const before = lastSeenByTabId.get(tabId)
    shown.own =
      terminalSessionNameEntries().get(shown.key)?.title === shown.name ||
      (before?.own && before.key === shown.key && before.name === shown.name)
  }
}

function reconcileNames(
  state: AppState,
  now: number,
  options: TerminalSessionNamePassOptions
): TerminalSessionNamePassResult {
  const result: TerminalSessionNamePassResult = {
    hostSkipped: false,
    recheckAt: null,
    retitles: []
  }
  const only = options.onlyTabIds
  for (const [tabId, write] of localNameWriteByTabId) {
    if (now - write.at >= LOCAL_TAB_NAME_WRITE_GRACE_MS) {
      localNameWriteByTabId.delete(tabId)
    }
  }
  for (const map of [renamedFromByTabId, pendingHostRenameByTabId]) {
    for (const tabId of map.keys()) {
      if (!tabIsOpen(state, tabId)) {
        map.delete(tabId)
      }
    }
  }
  if (!only) {
    settleDeferredOfClosedTabs(state, now, result)
  }
  if (!hasTerminalSessionNames() && !tabsNamed(state)) {
    if (!only) {
      // Nothing is named, so nothing seen before still matters; a stale view would make a name
      // that arrives later look settled to the close-time check.
      lastSeenByTabId.clear()
    }
    return result
  }
  let conversations: readonly AgentPaneConversation<AiVaultAgent>[]
  if (only) {
    const scoped: AgentPaneConversation<AiVaultAgent>[] = []
    for (const tabId of only) {
      const worktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
      if (!worktreeId) {
        continue
      }
      const conversation = collectAgentPaneConversations(state, isAiVaultAgent, {
        tab: { worktreeId, tabId }
      })[0]
      if (conversation) {
        scoped.push(conversation)
      }
    }
    conversations = scoped
  } else if (options.index) {
    options.index.sync(state)
    conversations = options.index.list()
  } else {
    conversations = collectAgentPaneConversations(state, isAiVaultAgent)
  }
  const seen = new Map<string, SeenTabName>()
  for (const conversation of conversations) {
    const tab = findLastTabWithId(state.tabsByWorktree, conversation.worktreeId, conversation.tabId)
    const binding = bindingOf(state, conversation)
    if (!tab || binding === null) {
      continue
    }
    if (binding === 'host-unknown') {
      result.hostSkipped = true
      continue
    }
    const name = normalizeTerminalSessionName(tab.customTitle)
    const previous = lastSeenByTabId.get(tab.id)
    seen.set(tab.id, { key: binding.key, paneKey: binding.paneKey, name })
    const write = localNameWriteByTabId.get(tab.id)
    if (write && write.name !== name) {
      // This client's rename has not echoed back yet, so the name showing may be stale or a change
      // made elsewhere; decide once the window ends, even if the tab closes first.
      const due = write.at + LOCAL_TAB_NAME_WRITE_GRACE_MS
      deferredByTabId.set(tab.id, {
        executionHostId: binding.executionHostId,
        sessionId: binding.providerSession.id,
        agent: binding.agent,
        name,
        replacedNames: write.replacedNames,
        due
      })
      result.recheckAt = Math.min(result.recheckAt ?? due, due)
      keepUnsettledSwap(seen, tab.id, previous, binding)
      continue
    }
    deferredByTabId.delete(tab.id)
    // A retitle that arrived shows the name of the session it was made for, not of the last one seen.
    const shownFor = write?.followed ? { ...write.followed, name, own: true } : previous
    if (followSwappedSession(tab.id, binding, name, shownFor, now, result)) {
      const pendingName = localNameWriteByTabId.get(tab.id)?.name
      if (pendingName !== undefined && pendingName !== name) {
        keepUnsettledSwap(seen, tab.id, previous, binding)
      }
      continue
    }
    const entry = getTerminalSessionNameEntry(binding.executionHostId, binding.providerSession.id)
    const owned = entry?.tabId === tab.id
    // The session is known now; what the tab showed before renames made while starting decides
    // below whether it takes the session's saved name.
    const renamedFrom = renamedFromByTabId.get(tab.id)
    renamedFromByTabId.delete(tab.id)
    // A person's rename made while this session's host was unknown names it once the host is known
    // and the tab shows that name; it never names a different session.
    const pending = pendingHostRenameByTabId.get(tab.id)
    pendingHostRenameByTabId.delete(tab.id)
    if (
      pending?.sessionId === binding.providerSession.id &&
      pending.name === name &&
      // A name another tab or window saved for this session since then is newer and stands.
      !(entry && !owned && entry.savedAt > pending.savedAt)
    ) {
      saveTerminalSessionName({
        executionHostId: binding.executionHostId,
        sessionId: binding.providerSession.id,
        agent: binding.agent,
        tabId: tab.id,
        title: name
      })
      continue
    }
    const renamedWhileBound =
      previous !== undefined && previous.key === binding.key && previous.name !== name
    // Why not any named tab: a session resumed by hand inside a tab already named something else
    // must keep its own name. Only a tab showing that name (a resume we named), renamed while
    // running the session, or renamed here from that name takes it from a closed owner.
    const closedOwner =
      entry !== undefined &&
      !owned &&
      getTerminalTabOwnerWorktreeId(state.tabsByWorktree, entry.tabId) === null
    const renamedFromSavedName = renamedFrom !== undefined && renamedFrom === entry?.title
    if (name) {
      if (
        !entry ||
        (owned && entry.title !== name) ||
        (closedOwner && (entry.title === name || renamedWhileBound || renamedFromSavedName))
      ) {
        saveTerminalSessionName({
          executionHostId: binding.executionHostId,
          sessionId: binding.providerSession.id,
          agent: binding.agent,
          tabId: tab.id,
          title: name
        })
      }
    } else if (owned || (closedOwner && (renamedWhileBound || renamedFromSavedName))) {
      const shownBeforeClear = [
        renamedFromSavedName ? renamedFrom : '',
        renamedWhileBound ? previous.name : ''
      ]
      forgetTerminalSessionNames(namesClearedBy(state, tab.id, binding, shownBeforeClear))
    }
  }
  if (only) {
    // These tabs are closing; nothing seen of them matters to later passes.
    for (const tabId of only) {
      lastSeenByTabId.delete(tabId)
    }
  } else {
    markOwnNames(seen)
    replaceLastSeen(seen)
  }
  return result
}
