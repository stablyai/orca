import type { AgentMessageSender } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import type {
  AgentSenderPublication,
  AgentSenderRevision
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-associations'
import {
  agentSenderPublicationPatch,
  deliveredAgentSenderRevision,
  type AgentSenderPublications
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-publication-patch'
import {
  resolveAgentSenderAssociation,
  type AgentSenderResolution
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-resolution'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import {
  createMobileAgentSenderIndexCache,
  indexLiveTabs,
  isAgentSenderPublication,
  isAgentSenderRevision,
  mobileSenderPairKey,
  sameMobileAgentSenderLocation,
  type MobileLiveTabScope,
  type MobileLocatedAgentSender,
  type MobileTerminalIdentity
} from './mobile-agent-sender-index'
import {
  createMobileAgentSenderOmissionTracker,
  isSameEpochAtMost
} from './mobile-agent-sender-omission-tracker'

export type {
  MobileIndexedTab,
  MobileLiveTabScope,
  MobileLocatedAgentSender,
  MobileTerminalIdentity
} from './mobile-agent-sender-index'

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

function notifyAll(targets: Iterable<() => void>): void {
  for (const listener of targets) {
    listener()
  }
}

export function createMobileAgentSenderStore() {
  let publications: AgentSenderPublications = Object.freeze({})
  const indexCache = createMobileAgentSenderIndexCache()
  const liveScopes = new Map<string, MobileLiveTabScope>()
  const omissionTracker = createMobileAgentSenderOmissionTracker()
  const channelListeners = new Map<string, Set<() => void>>()
  const hostListeners = new Map<string, Set<() => void>>()
  const tabScopeListeners = new Map<string, Set<() => void>>()

  function hasStoredRevisionAtLeast(
    host: string,
    scope: string,
    revision: AgentSenderRevision
  ): boolean {
    const scopes = publications[host]
    const whole = scopes?.['*']
    if (whole && isSameEpochAtMost(revision, deliveredAgentSenderRevision(whole))) {
      return true
    }
    const current = scopes?.[scope]
    return Boolean(current && isSameEpochAtMost(revision, deliveredAgentSenderRevision(current)))
  }

  function patchPublication(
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
    if (removed && !publication) {
      omissionTracker.clearPublicationToken(host, scope, mobileSenderPairKey(host, scope))
    }
    const pending = new Set<() => void>()
    if (Object.hasOwn(previous, host) !== Object.hasOwn(next, host)) {
      hostListeners.get(host)?.forEach((listener) => pending.add(listener))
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
    return true
  }

  function applyPublication(
    host: string,
    scope: string,
    publication: AgentSenderPublication | undefined,
    removed = false
  ): boolean {
    const scopeKey = mobileSenderPairKey(host, scope)
    if (removed) {
      omissionTracker.clearScope(scopeKey)
    } else if (publication) {
      if (omissionTracker.isOlderThanOmitted(scopeKey, publication.revision)) {
        return false
      }
      omissionTracker.acceptPublication(scopeKey, publication.revision)
    }
    const prevPub = scope !== '*' ? publications[host]?.[scope] : undefined
    const beforeRev = prevPub && deliveredAgentSenderRevision(prevPub)
    const changed = patchPublication(host, scope, publication, removed)
    if (publication && scope !== '*') {
      const nextPub = publications[host]?.[scope]
      const afterRev = nextPub && deliveredAgentSenderRevision(nextPub)
      if (changed || (afterRev && afterRev !== beforeRev)) {
        omissionTracker.notePublication(scopeKey)
      }
    }
    return changed
  }

  return {
    captureListFence: omissionTracker.captureListFence,
    applyPublication,
    applySessionTabsResult(
      host: string,
      result: {
        worktree: string
        agentSenderAssociations?: unknown
        agentSenderAssociationsOmitted?: unknown
        removed?: true
      },
      source: 'list' | 'superseded-list' | 'stream' = 'stream',
      listFence?: number
    ): boolean {
      const publication = result.agentSenderAssociations
      if (publication !== undefined) {
        return isAgentSenderPublication(publication)
          ? applyPublication(host, result.worktree, publication, result.removed === true)
          : false
      }
      if (result.removed === true) {
        return applyPublication(host, result.worktree, undefined, true)
      }
      const scopeKey = mobileSenderPairKey(host, result.worktree)
      const omitted = result.agentSenderAssociationsOmitted
      if (omitted !== undefined) {
        if (
          !isAgentSenderRevision(omitted) ||
          hasStoredRevisionAtLeast(host, result.worktree, omitted)
        ) {
          return false
        }
        const outcome = omissionTracker.recordOmission(
          scopeKey,
          omitted,
          source === 'stream' ? 'stream' : 'list'
        )
        // Keep current senders while a list sync is pending; clear once list also omits (unsatisfiable).
        return outcome === 'unsatisfiable'
          ? patchPublication(host, result.worktree, undefined, true)
          : false
      }
      if (source === 'list' || source === 'superseded-list') {
        return omissionTracker.shouldClearMarkerlessList(scopeKey, source, listFence)
          ? patchPublication(host, result.worktree, undefined, true)
          : false
      }
      return false
    },
    noteSenderSyncFailure(host: string, scope: string): boolean {
      return (
        omissionTracker.recordSyncFailure(mobileSenderPairKey(host, scope)) &&
        patchPublication(host, scope, undefined, true)
      )
    },
    needsSenderSync(host: string, scope: string): boolean {
      return omissionTracker.needsSync(mobileSenderPairKey(host, scope))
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
      const pending = new Set(tabScopeListeners.get(scopeId))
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
            listeners.forEach((listener) => pending.add(listener))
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
      notifyAll(new Set(tabScopeListeners.get(scopeId)))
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
      channels.forEach((channel) => addSetEntry(channelListeners, channel, notify))
      return () => {
        removeSetEntry(hostListeners, host, notify)
        removeSetEntry(tabScopeListeners, scopeId, notify)
        channels.forEach((channel) => removeSetEntry(channelListeners, channel, notify))
      }
    }
  }
}

export type MobileAgentSenderStore = ReturnType<typeof createMobileAgentSenderStore>
export const mobileAgentSenderStore = createMobileAgentSenderStore()
