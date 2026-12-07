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
  isAgentSenderPublication,
  isAgentSenderRevision,
  isSafeSenderScope,
  mobileSenderPairKey,
  type MobileLiveTabScope,
  type MobileLocatedAgentSender,
  type MobileTerminalIdentity
} from './mobile-agent-sender-index'
import {
  createMobileAgentSenderOmissionTracker,
  isSameEpochAtMost
} from './mobile-agent-sender-omission-tracker'
import {
  createMobileAgentLiveScopes,
  createMobileAgentSenderScopeOwners,
  createMobileAgentSenderSubscriptions,
  matchesMobileSenderHostId,
  notifyAll
} from './mobile-agent-sender-subscriptions'

export type {
  MobileIndexedTab,
  MobileLiveTabScope,
  MobileLocatedAgentSender,
  MobileTerminalIdentity
} from './mobile-agent-sender-index'

export function createMobileAgentSenderStore() {
  let publications: AgentSenderPublications = Object.freeze({})
  const indexCache = createMobileAgentSenderIndexCache()
  const subscriptions = createMobileAgentSenderSubscriptions(indexCache)
  const scopeOwners = createMobileAgentSenderScopeOwners()
  const liveScopes = createMobileAgentLiveScopes(subscriptions)
  const omissionTracker = createMobileAgentSenderOmissionTracker()

  function storedScope(host: string, scope: string): AgentSenderPublication | undefined {
    const scopes = Object.hasOwn(publications, host) ? publications[host] : undefined
    return scopes && Object.hasOwn(scopes, scope) ? scopes[scope] : undefined
  }

  function hasStoredRevisionAtLeast(
    host: string,
    scope: string,
    revision: AgentSenderRevision
  ): boolean {
    const whole = storedScope(host, '*')
    if (whole && isSameEpochAtMost(revision, deliveredAgentSenderRevision(whole))) {
      return true
    }
    const current = storedScope(host, scope)
    return Boolean(current && isSameEpochAtMost(revision, deliveredAgentSenderRevision(current)))
  }

  function commitPublications(
    next: AgentSenderPublications,
    affectedHosts: Iterable<string>,
    extraPending?: Iterable<() => void>
  ): void {
    const previous = publications
    publications = next
    subscriptions.notifyPublicationChange(previous, next, affectedHosts, extraPending)
    for (const host of affectedHosts) {
      if (!Object.hasOwn(next, host)) {
        indexCache.clearHost(host)
      }
    }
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
    if (removed && !publication) {
      omissionTracker.clearPublicationToken(host, scope, mobileSenderPairKey(host, scope))
    }
    commitPublications(next, [host])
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
    const prevPub = scope !== '*' ? storedScope(host, scope) : undefined
    const beforeRev = prevPub && deliveredAgentSenderRevision(prevPub)
    const changed = patchPublication(host, scope, publication, removed)
    if (publication && scope !== '*') {
      const nextPub = storedScope(host, scope)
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
      if (!isSafeSenderScope(result.worktree)) {
        return false
      }
      const publication = result.agentSenderAssociations
      if (publication !== undefined) {
        if (isAgentSenderPublication(publication)) {
          return applyPublication(host, result.worktree, publication, result.removed === true)
        }
        if (source === 'list' || source === 'superseded-list') {
          return (
            omissionTracker.recordSyncFailure(mobileSenderPairKey(host, result.worktree)) &&
            patchPublication(host, result.worktree, undefined, true)
          )
        }
        return false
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
      return liveScopes.read(host, worktreeId)
    },
    updateLiveTabs(
      host: string,
      worktreeId: string,
      owner: symbol,
      tabs: readonly MobileSessionTab[],
      terminals: readonly MobileTerminalIdentity[],
      now: number
    ): void {
      liveScopes.update(publications, host, worktreeId, owner, tabs, terminals, now)
    },
    removeLiveTabs(host: string, worktreeId: string, owner: symbol): void {
      liveScopes.remove(publications, host, worktreeId, owner)
    },
    retainScope: scopeOwners.retain,
    releaseScope(host: string, scope: string, owner: symbol): boolean {
      const { released, hostEmpty } = scopeOwners.release(host, scope, owner)
      if (!released) {
        return false
      }
      omissionTracker.clearScope(mobileSenderPairKey(host, scope))
      const scopes = Object.hasOwn(publications, host) ? publications[host] : undefined
      if (hostEmpty) {
        omissionTracker.clearHost((entryHost) => entryHost === host)
        if (!scopes) {
          indexCache.clearHost(host)
          return false
        }
        const next = { ...publications }
        delete next[host]
        commitPublications(next, [host])
        return true
      }
      if (!scopes || !Object.hasOwn(scopes, scope)) {
        return false
      }
      const nextScopes = { ...scopes }
      delete nextScopes[scope]
      commitPublications({ ...publications, [host]: nextScopes }, [host])
      return true
    },
    forgetHost(hostId: string): boolean {
      const matches = (hostKey: string) => matchesMobileSenderHostId(hostKey, hostId)
      const pending = new Set<() => void>()
      let evicted = liveScopes.evictMatching(publications, matches, pending)
      if (omissionTracker.clearHost(matches)) {
        evicted = true
      }
      const removedHosts = Object.keys(publications).filter(matches)
      if (removedHosts.length > 0) {
        const next = { ...publications }
        for (const hostKey of removedHosts) {
          delete next[hostKey]
        }
        commitPublications(next, removedHosts, pending)
        indexCache.clearHostMatching(matches)
        return true
      }
      indexCache.clearHostMatching(matches)
      notifyAll(pending)
      return evicted
    },
    subscribeSender: subscriptions.subscribeSender
  }
}

export type MobileAgentSenderStore = ReturnType<typeof createMobileAgentSenderStore>
export const mobileAgentSenderStore = createMobileAgentSenderStore()
