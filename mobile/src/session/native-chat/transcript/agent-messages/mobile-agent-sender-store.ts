import { chatPaneKey } from '../../../../../../src/shared/agent-session/view/structured-agent-session-projection'
import type { AgentMessageSender } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import type { AgentMessageSenderView } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import type { AgentSenderPublication } from '../../../../../../src/shared/orchestration/mailbox/agent-sender-associations'
import {
  agentSenderPublicationPatch,
  type AgentSenderPublications
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-publication-patch'
import {
  resolveAgentSenderAssociation,
  type AgentSenderResolution
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-resolution'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { resolveMobileTerminalTabAgentId } from '../../../tabs/mobile-terminal-tab-agent'
import {
  createMobileAgentSenderIndexCache,
  isAgentSenderPublication,
  mobileSenderPairKey,
  sameMobileAgentSenderLocation,
  type MobileLocatedAgentSender
} from './mobile-agent-sender-index'

export type { MobileLocatedAgentSender }
export type MobileTerminalIdentity = { handle: string; agentIdentity?: string }
export type MobileIndexedTab = {
  tab: MobileSessionTab
  agentType: AgentMessageSenderView['agentType']
}
export type MobileLiveTabScope = {
  owner: symbol
  tabs: readonly MobileSessionTab[]
  terminals: readonly MobileTerminalIdentity[]
  now: number
  byPaneKey: ReadonlyMap<string, MobileIndexedTab>
  bySessionId: ReadonlyMap<string, MobileIndexedTab>
  legacy: ReadonlyMap<string, MobileIndexedTab>
}

function indexLiveTabs(
  tabs: readonly MobileSessionTab[],
  terminals: readonly MobileTerminalIdentity[]
): Pick<MobileLiveTabScope, 'byPaneKey' | 'bySessionId' | 'legacy'> {
  const identities = new Map(terminals.map((t) => [t.handle, t.agentIdentity]))
  const byPaneKey = new Map<string, MobileIndexedTab>()
  const bySessionId = new Map<string, MobileIndexedTab>()
  const legacy = new Map<string, MobileIndexedTab>()
  for (const tab of tabs) {
    if (tab.type === 'agent-session') {
      const entry: MobileIndexedTab = { tab, agentType: tab.agent }
      byPaneKey.set(chatPaneKey(tab.sessionId), entry)
      bySessionId.set(tab.sessionId, entry)
      legacy.set(`chat:${tab.sessionId}`, entry)
    } else if (tab.type === 'terminal') {
      const hostIdentity = tab.terminal ? identities.get(tab.terminal) : undefined
      const entry: MobileIndexedTab = {
        tab,
        agentType: resolveMobileTerminalTabAgentId(tab, hostIdentity) ?? undefined
      }
      if (tab.agentStatus?.paneKey) {
        byPaneKey.set(tab.agentStatus.paneKey, entry)
      }
      if (tab.leafId) {
        byPaneKey.set(`${tab.parentTabId ?? tab.id}:${tab.leafId}`, entry)
      }
      if (tab.terminal) {
        legacy.set(`terminal:${tab.terminal}`, entry)
      }
    }
  }
  return { byPaneKey, bySessionId, legacy }
}

function addSetEntry<K, V>(map: Map<K, Set<V>>, id: K, value: V): void {
  let set = map.get(id)
  if (!set) {
    set = new Set()
    map.set(id, set)
  }
  set.add(value)
}

function removeSetEntry<K, V>(map: Map<K, Set<V>>, id: K, value: V): void {
  const set = map.get(id)
  if (!set) {
    return
  }
  set.delete(value)
  if (set.size === 0) {
    map.delete(id)
  }
}

function notifyAll(targets: Iterable<() => void>): void {
  for (const listener of targets) {
    listener()
  }
}

export function createMobileAgentSenderStore() {
  let publications: AgentSenderPublications = Object.freeze({})
  const indexCache = createMobileAgentSenderIndexCache()
  const liveScopes = new Map<string, MobileLiveTabScope>()
  const channelListeners = new Map<string, Set<() => void>>()
  const hostListeners = new Map<string, Set<() => void>>()
  const tabScopeListeners = new Map<string, Set<() => void>>()
  const anyListeners = new Set<() => void>()

  function applyPublication(
    host: string,
    scope: string,
    publication: AgentSenderPublication | undefined,
    removed = false
  ): boolean {
    const previous = publications
    const patch = agentSenderPublicationPatch(
      { agentSenderPublicationsByHost: previous },
      host,
      scope,
      publication,
      removed
    )
    const next = patch.agentSenderPublicationsByHost
    if (!next || next === previous) {
      return false
    }
    publications = next
    const pending = new Set<() => void>(anyListeners)
    if (Object.hasOwn(previous, host) !== Object.hasOwn(next, host)) {
      for (const listener of hostListeners.get(host) ?? []) {
        pending.add(listener)
      }
    }
    if (channelListeners.size > 0) {
      const before = indexCache.forPublications(previous)
      const after = indexCache.forPublications(next)
      for (const [channel, listeners] of channelListeners) {
        const [subHost, subIdentity]: [string, string] = JSON.parse(channel)
        if (
          !sameMobileAgentSenderLocation(
            indexCache.lookup(before, subHost, subIdentity),
            indexCache.lookup(after, subHost, subIdentity)
          )
        ) {
          for (const listener of listeners) {
            pending.add(listener)
          }
        }
      }
    }
    notifyAll(pending)
    return true
  }

  return {
    applyPublication,
    applySessionTabsResult(
      host: string,
      result: { worktree: string; agentSenderAssociations?: unknown; removed?: true }
    ): boolean {
      const publication = result.agentSenderAssociations
      if (publication !== undefined) {
        return isAgentSenderPublication(publication)
          ? applyPublication(host, result.worktree, publication, result.removed === true)
          : false
      }
      return result.removed === true
        ? applyPublication(host, result.worktree, undefined, true)
        : false
    },
    hasPublication(host: string): boolean {
      return Object.hasOwn(publications, host)
    },
    resolve(
      host: string,
      sender: AgentMessageSender,
      dispatchId?: string
    ): AgentSenderResolution<MobileLocatedAgentSender> {
      const hasPub = Object.hasOwn(publications, host)
      const index = hasPub ? indexCache.forPublications(publications) : undefined
      return resolveAgentSenderAssociation(
        hasPub,
        (identity) => (index ? indexCache.lookup(index, host, identity) : undefined),
        sender,
        dispatchId
      )
    },
    readLiveTabScope(host: string, worktreeId: string): MobileLiveTabScope | undefined {
      return liveScopes.get(mobileSenderPairKey(host, worktreeId))
    },
    updateLiveTabs(
      host: string,
      worktreeId: string,
      owner: symbol,
      tabs: readonly MobileSessionTab[],
      terminals: readonly MobileTerminalIdentity[],
      now: number
    ): void {
      const scopeId = mobileSenderPairKey(host, worktreeId)
      const previous = liveScopes.get(scopeId)
      if (
        previous &&
        previous.owner === owner &&
        previous.tabs === tabs &&
        previous.terminals === terminals &&
        previous.now === now
      ) {
        return
      }
      const indexed =
        previous && previous.tabs === tabs && previous.terminals === terminals
          ? {
              byPaneKey: previous.byPaneKey,
              bySessionId: previous.bySessionId,
              legacy: previous.legacy
            }
          : indexLiveTabs(tabs, terminals)
      liveScopes.set(scopeId, { owner, tabs, terminals, now, ...indexed })
      const pending = new Set<() => void>(anyListeners)
      for (const listener of tabScopeListeners.get(scopeId) ?? []) {
        pending.add(listener)
      }
      // Cross-host federated attachments wake only cards currently located on this host/worktree.
      if (channelListeners.size > 0) {
        const index = indexCache.forPublications(publications)
        for (const [channel, listeners] of channelListeners) {
          const [subHost, subIdentity]: [string, string] = JSON.parse(channel)
          if (subHost === host) {
            continue
          }
          const located = indexCache.lookup(index, subHost, subIdentity)
          if (located && located.host === host && located.worktreeId === worktreeId) {
            for (const listener of listeners) {
              pending.add(listener)
            }
          }
        }
      }
      notifyAll(pending)
    },
    removeLiveTabs(host: string, worktreeId: string, owner: symbol): void {
      const scopeId = mobileSenderPairKey(host, worktreeId)
      if (liveScopes.get(scopeId)?.owner !== owner) {
        return
      }
      liveScopes.delete(scopeId)
      const pending = new Set<() => void>(anyListeners)
      for (const listener of tabScopeListeners.get(scopeId) ?? []) {
        pending.add(listener)
      }
      notifyAll(pending)
    },
    subscribe(notify: () => void): () => void {
      anyListeners.add(notify)
      return () => {
        anyListeners.delete(notify)
      }
    },
    subscribeSender(
      host: string,
      worktreeId: string,
      identities: readonly string[],
      notify: () => void
    ): () => void {
      const scopeId = mobileSenderPairKey(host, worktreeId)
      const channels = identities.map((identity) => mobileSenderPairKey(host, identity))
      addSetEntry(hostListeners, host, notify)
      addSetEntry(tabScopeListeners, scopeId, notify)
      for (const channel of channels) {
        addSetEntry(channelListeners, channel, notify)
      }
      return () => {
        removeSetEntry(hostListeners, host, notify)
        removeSetEntry(tabScopeListeners, scopeId, notify)
        for (const channel of channels) {
          removeSetEntry(channelListeners, channel, notify)
        }
      }
    },
    publicationsSnapshotForTest(): AgentSenderPublications {
      return publications
    },
    indexWorkForTest(): { joins: number } {
      return indexCache.workForTest()
    },
    resetForTest(): void {
      publications = Object.freeze({})
      liveScopes.clear()
      indexCache.resetForTest()
    }
  }
}

export type MobileAgentSenderStore = ReturnType<typeof createMobileAgentSenderStore>
export const mobileAgentSenderStore = createMobileAgentSenderStore()
