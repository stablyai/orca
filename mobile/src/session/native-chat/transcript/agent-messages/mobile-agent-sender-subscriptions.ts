import type { AgentSenderPublications } from '../../../../../../src/shared/orchestration/mailbox/agent-sender-publication-patch'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import {
  indexLiveTabs,
  mobileSenderPairKey,
  sameMobileAgentSenderLocation,
  type MobileAgentSenderIndexCache,
  type MobileLiveTabScope,
  type MobileSenderIndex,
  type MobileTerminalIdentity
} from './mobile-agent-sender-index'

const noopUnsubscribe = () => {}

function addSetEntry<K, V>(map: Map<K, Set<V>>, id: K, value: V): void {
  const existing = map.get(id)
  if (existing) {
    existing.add(value)
    return
  }
  map.set(id, new Set([value]))
}

function removeSetEntry<K, V>(map: Map<K, Set<V>>, id: K, value: V): void {
  const set = map.get(id)
  if (set?.delete(value) && set.size === 0) {
    map.delete(id)
  }
}

export function notifyAll(targets: Iterable<() => void>): void {
  for (const listener of targets) {
    listener()
  }
}

export function matchesMobileSenderHostId(hostKey: string, hostId: string): boolean {
  return hostKey === hostId || hostKey.startsWith(`${hostId}\n`)
}

export function createMobileAgentSenderScopeOwners() {
  const scopeOwners = new Map<string, Set<symbol>>()
  const hostScopes = new Map<string, Set<string>>()

  return {
    retain(host: string, scope: string, owner: symbol): void {
      const scopeId = mobileSenderPairKey(host, scope)
      addSetEntry(scopeOwners, scopeId, owner)
      addSetEntry(hostScopes, host, scopeId)
    },
    release(host: string, scope: string, owner: symbol): { released: boolean; hostEmpty: boolean } {
      const scopeId = mobileSenderPairKey(host, scope)
      const owners = scopeOwners.get(scopeId)
      if (!owners?.delete(owner) || owners.size > 0) {
        return { released: false, hostEmpty: false }
      }
      scopeOwners.delete(scopeId)
      removeSetEntry(hostScopes, host, scopeId)
      return { released: true, hostEmpty: !hostScopes.has(host) }
    }
  }
}

export function createMobileAgentSenderSubscriptions(indexCache: MobileAgentSenderIndexCache) {
  const channelListeners = new Map<string, Set<() => void>>()
  const hostListeners = new Map<string, Set<() => void>>()
  const tabScopeListeners = new Map<string, Set<() => void>>()

  function collectLiveScopeListeners(
    publications: AgentSenderPublications,
    host: string,
    worktreeId: string,
    scopeId: string
  ): Set<() => void> {
    const pending = new Set(tabScopeListeners.get(scopeId))
    // Wake cards on other worktrees or hosts whose resolved sender runs in this live tab scope.
    if (channelListeners.size > 0) {
      let index: MobileSenderIndex | undefined
      for (const [channel, listeners] of channelListeners) {
        let hasUnnotified = false
        for (const listener of listeners) {
          if (!pending.has(listener)) {
            hasUnnotified = true
            break
          }
        }
        if (!hasUnnotified) {
          continue
        }
        const [subHost, subIdentity]: [string, string] = JSON.parse(channel)
        index ??= indexCache.forPublications(publications)
        const located = indexCache.lookup(index, subHost, subIdentity)
        if (located && located.host === host && located.worktreeId === worktreeId) {
          listeners.forEach((listener) => pending.add(listener))
        }
      }
    }
    return pending
  }

  return {
    collectLiveScopeListeners,
    notifyPublicationChange(
      previous: AgentSenderPublications,
      next: AgentSenderPublications,
      affectedHosts: Iterable<string>,
      extraPending?: Iterable<() => void>
    ): void {
      const pending = new Set<() => void>(extraPending)
      for (const host of affectedHosts) {
        if (Object.hasOwn(previous, host) !== Object.hasOwn(next, host)) {
          hostListeners.get(host)?.forEach((listener) => pending.add(listener))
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
            listeners.forEach((listener) => pending.add(listener))
          }
        }
      }
      notifyAll(pending)
    },
    subscribeSender(
      host: string,
      worktreeId: string,
      identities: readonly string[],
      notify: () => void
    ): () => void {
      if (identities.length === 0) {
        return noopUnsubscribe
      }
      const scopeId = mobileSenderPairKey(host, worktreeId)
      const channels = identities.map((identity) => mobileSenderPairKey(host, identity))
      addSetEntry(hostListeners, host, notify)
      addSetEntry(tabScopeListeners, scopeId, notify)
      channels.forEach((channel) => addSetEntry(channelListeners, channel, notify))
      return () => {
        removeSetEntry(hostListeners, host, notify)
        removeSetEntry(tabScopeListeners, scopeId, notify)
        channels.forEach((channel) => removeSetEntry(channelListeners, channel, notify))
      }
    }
  }
}

export type MobileAgentSenderSubscriptions = ReturnType<typeof createMobileAgentSenderSubscriptions>

export function createMobileAgentLiveScopes(subscriptions: MobileAgentSenderSubscriptions) {
  const liveScopes = new Map<string, MobileLiveTabScope>()

  return {
    read(host: string, worktreeId: string): MobileLiveTabScope | undefined {
      return liveScopes.get(mobileSenderPairKey(host, worktreeId))
    },
    update(
      publications: AgentSenderPublications,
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
      notifyAll(subscriptions.collectLiveScopeListeners(publications, host, worktreeId, scopeId))
    },
    remove(
      publications: AgentSenderPublications,
      host: string,
      worktreeId: string,
      owner: symbol
    ): void {
      const scopeId = mobileSenderPairKey(host, worktreeId)
      if (liveScopes.get(scopeId)?.owner !== owner) {
        return
      }
      const pending = subscriptions.collectLiveScopeListeners(
        publications,
        host,
        worktreeId,
        scopeId
      )
      liveScopes.delete(scopeId)
      notifyAll(pending)
    },
    evictMatching(
      publications: AgentSenderPublications,
      matches: (host: string) => boolean,
      pending: Set<() => void>
    ): boolean {
      let evicted = false
      for (const scopeId of liveScopes.keys()) {
        const [scopeHost, scopeWorktree]: [string, string] = JSON.parse(scopeId)
        if (matches(scopeHost)) {
          for (const listener of subscriptions.collectLiveScopeListeners(
            publications,
            scopeHost,
            scopeWorktree,
            scopeId
          )) {
            pending.add(listener)
          }
          liveScopes.delete(scopeId)
          evicted = true
        }
      }
      return evicted
    }
  }
}
