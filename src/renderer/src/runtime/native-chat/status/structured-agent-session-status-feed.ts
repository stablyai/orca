// Share one read-only host status stream per target. Retain latest summaries across disconnect and merge fresh snapshots; tab maps own visibility, so this feed retracts only deleted chats' summaries.

import { AGENT_SESSION_WORKSPACE_SLEEP_MARK_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
import { readAgentSessionErrorRefusal } from '#shared/agent-session/failures/agent-session-write-failure'
import type {
  AgentSessionConversationName,
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../../shared/agent-session/agent-session-wire'
import { applyAgentSessionConversationNames } from '../../../../../shared/agent-session/conversation-naming/agent-session-conversation-names'
import {
  AgentSessionAssociationObservation,
  applyAgentSessionStatusEvent,
  revokeAgentSessionStatusLiveInPlace
} from '../../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import { AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/view/agent-session-attention-capabilities'
import { agentSessionStatusSleptAt } from '../../../../../shared/agent-session/view/agent-session-status-slept-at'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeStructuredAgentSessionStatus } from '../requests/structured-agent-session-subscriptions'
import { holdUntilRelayedHostFollowable } from '../../hosts/relayed-wsl-hosts/relayed-wsl-host-follow-hold'
import {
  createStructuredAgentSessionStatusDispatch,
  membershipChanges
} from './structured-agent-session-status-dispatch'
import { createStructuredAgentSessionClosedChatIndex } from './structured-agent-session-closed-chat-index'

import type { StructuredAgentSessionStatusFeedOwner } from './structured-agent-session-status-feed-owner'
export type { StructuredAgentSessionStatusFeedOwner } from './structured-agent-session-status-feed-owner'

const RECONNECT_MAX_DELAY_MS = 5_000

/** `stop` is the map's own teardown, not part of the owner contract callers hold. */
type OwnedStatusFeed = StructuredAgentSessionStatusFeedOwner & { stop: () => void }

const owners = new Map<string, OwnedStatusFeed>()

export function structuredAgentSessionStatusFeedKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

function createOwner(target: RuntimeClientTarget): OwnedStatusFeed {
  // Updated in place like a keyed entity store: one session's change must not copy every retained summary.
  const snapshot = new Map<string, AgentSessionStatusSummary>()
  const names = new Map<string, AgentSessionConversationName>()
  let namingRevision = 0
  const associations = new AgentSessionAssociationObservation()
  let namingActiveSessionIds: Set<string> | null = null
  const confirmedSessions = new Set<string>()
  // Disconnect revokes live execution, but each chat's last Sleep answer still holds.
  const knownSleep = new Map<string, number | null>()
  const dispatch = createStructuredAgentSessionStatusDispatch()
  const emit = dispatch.emit
  const activations = new Set<symbol>()
  const passiveFollowers = new Set<symbol>()
  const followed = (): boolean => activations.size + passiveFollowers.size > 0
  // Refused as having no chat host while only passive followers asked, so nothing is retrying.
  let dormant = false
  const closedChats = createStructuredAgentSessionClosedChatIndex()
  let resolveAnswer: (() => void) | undefined
  const pendingAnswer = (): Promise<void> =>
    new Promise<void>((resolve) => {
      resolveAnswer = resolve
    })
  let answered = pendingAnswer()
  const markAnswered = (): void => {
    resolveAnswer?.()
    resolveAnswer = undefined
  }
  const resetAnswer = (): void => {
    if (!resolveAnswer) {
      answered = pendingAnswer()
    }
  }
  let sleepResolved = false
  let generation = 0
  let handle: { unsubscribe: () => void } | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let held: (() => void) | null = null

  const applyEvent = (event: AgentSessionStatusEvent): void => {
    closedChats.apply(event)
    const touched = new Set<string>()
    let wholeHost = false
    if (event.type === 'snapshot') {
      if (event.namingActiveSessionIds === undefined) {
        markAnswered()
      }
      // Naming metadata precedes the full status snapshot and says nothing about Sleep.
      const resolvesSleep = !sleepResolved && event.namingActiveSessionIds === undefined
      sleepResolved ||= resolvesSleep
      // Resolving Sleep or first learning naming activity answers for every session, listed or not.
      wholeHost = resolvesSleep
      reconnectAttempt = 0
      if (event.namingActiveSessionIds !== undefined) {
        const next = new Set(event.namingActiveSessionIds)
        const moved = membershipChanges(namingActiveSessionIds, next)
        wholeHost ||= moved === null
        moved?.forEach((sessionId) => touched.add(sessionId))
        namingActiveSessionIds = next
      }
      // Paired-host frames are unchecked; the names fold ignores a malformed list, so must this.
      for (const note of Array.isArray(event.conversationNames) ? event.conversationNames : []) {
        if (typeof note?.sessionId === 'string') {
          touched.add(note.sessionId)
        }
      }
      for (const session of event.sessions) {
        confirmedSessions.add(session.sessionId)
        knownSleep.set(session.sessionId, agentSessionStatusSleptAt(session))
      }
    } else if (event.type === 'status') {
      confirmedSessions.add(event.session.sessionId)
      knownSleep.set(event.session.sessionId, agentSessionStatusSleptAt(event.session))
    } else if (event.type === 'removed' && Array.isArray(event.sessionIds)) {
      for (const sessionId of event.sessionIds) {
        confirmedSessions.delete(sessionId)
        knownSleep.delete(sessionId)
      }
    } else {
      return
    }
    associations.observe(event)
    // Mutate in place with a revision counter so a single rename never clones tens of thousands of entries.
    if (applyAgentSessionConversationNames(names, event)) {
      namingRevision += 1
    }
    for (const sessionId of applyAgentSessionStatusEvent(snapshot, event)) {
      touched.add(sessionId)
    }
    emit(wholeHost ? null : touched)
  }
  const active = (candidate: number): boolean => followed() && candidate === generation
  const clearReconnect = (): void => {
    held?.()
    held = null
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }
  const dropHandle = (): void => {
    handle?.unsubscribe()
    handle = null
  }
  let open = (): void => {}
  const scheduleReconnect = (candidate: number): void => {
    if (!active(candidate) || reconnectTimer) {
      return
    }
    const delay = Math.min(250 * 2 ** reconnectAttempt, RECONNECT_MAX_DELAY_MS)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (active(candidate)) {
        open()
      }
    }, delay)
  }
  // Lost contact revokes verified execution, never proves exit or settles sessions.
  const loseConnection = (candidate: number, error?: unknown): void => {
    if (candidate !== generation) {
      return
    }
    generation += 1
    resetAnswer()
    namingActiveSessionIds = null
    confirmedSessions.clear()
    revokeAgentSessionStatusLiveInPlace(snapshot)
    emit(null)
    dropHandle()
    const refusal = readAgentSessionErrorRefusal(error)
    if (refusal) {
      markAnswered()
    }
    dormant =
      activations.size === 0 &&
      refusal?.code === 'structured_agent_session_unsupported' &&
      refusal.details?.reason === 'hostDisabled'
    if (!dormant) {
      scheduleReconnect(generation)
    }
  }
  const subscribeToHost = (candidate: number): void => {
    void subscribeStructuredAgentSessionStatus(
      target,
      (event) => {
        if (!active(candidate)) {
          return
        }
        if (event.type === 'end') {
          loseConnection(candidate)
          return
        }
        applyEvent(event)
      },
      (error) => {
        if (active(candidate)) {
          loseConnection(candidate, error)
        }
      },
      () => {
        if (active(candidate)) {
          loseConnection(candidate)
        }
      }
    )
      .then((opened) => {
        if (active(candidate)) {
          handle = opened
        } else {
          opened.unsubscribe()
        }
      })
      .catch((error: unknown) => loseConnection(candidate, error))
  }
  open = (): void => {
    const candidate = ++generation
    resetAnswer()
    dormant = false
    associations.renew()
    dropHandle()
    if (target.kind !== 'environment') {
      // A local host is this build; only a remote one can predate the method.
      subscribeToHost(candidate)
      return
    }
    const environmentId = target.environmentId
    held?.()
    // Asleep on its machine: reopen once it is listed awake, not on a timer that is only refused.
    held = holdUntilRelayedHostFollowable(environmentId, () => {
      held = null
      if (active(candidate)) {
        open()
      }
    })
    if (held) {
      return
    }
    void Promise.all([
      runtimeEnvironmentSupportsCapability(
        environmentId,
        AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY
      ),
      runtimeEnvironmentSupportsCapability(
        environmentId,
        AGENT_SESSION_WORKSPACE_SLEEP_MARK_RUNTIME_CAPABILITY
      )
    ])
      .then(([supported, marksSleep]) => {
        if (!active(candidate)) {
          return
        }
        if (!marksSleep || !supported) {
          sleepResolved = true
          emit(null)
        }
        // Unsupported method is final to avoid endless relay probes; failed capability probes remain retryable.
        if (supported) {
          subscribeToHost(candidate)
          return
        }
        // No list will ever come, so nobody should wait for one.
        markAnswered()
        console.warn('[structured-session-status] host too old for the status feed', environmentId)
      })
      .catch(() => loseConnection(candidate))
  }
  const stop = (): void => {
    generation += 1
    resetAnswer()
    clearReconnect()
    dropHandle()
    dormant = false
    reconnectAttempt = 0
    // Teardown has no active readers; next subscription owns re-confirmation.
    const observed = confirmedSessions.size > 0 || namingActiveSessionIds !== null
    namingActiveSessionIds = null
    confirmedSessions.clear()
    // Readers that outlive activation (hooks that activate conditionally) must see lost observation too.
    if (revokeAgentSessionStatusLiveInPlace(snapshot).length > 0 || observed) {
      emit(null)
    }
  }

  const follow = (followers: Set<symbol>): (() => void) => {
    const token = Symbol('status-feed')
    const wasFollowed = followed()
    followers.add(token)
    // An activation reopens a stream the passive followers gave up on; a live one is shared.
    if (!wasFollowed || (dormant && followers === activations)) {
      open()
    }
    return () => {
      followers.delete(token)
      if (!followed()) {
        stop()
      }
    }
  }

  return {
    activate: () => follow(activations),
    followPassively: () => follow(passiveFollowers),
    whenAnswered: () => answered,
    getClosedChats: closedChats.read,
    subscribeClosedChats: closedChats.subscribe,
    getListedChats: closedChats.readAll,
    subscribeListedChats: closedChats.subscribeAll,
    getSnapshot: () => snapshot,
    getNamingSnapshot: () => names,
    getNamingRevision: () => namingRevision,
    getAssociationRevision: () => associations.revision,
    getSessionSleepState: (sessionId) => {
      const known = knownSleep.get(sessionId)
      return known !== undefined ? known : sleepResolved ? null : undefined
    },
    getNamingActive: (sessionId) => namingActiveSessionIds?.has(sessionId) ?? null,
    getSessionObservation: (sessionId) =>
      confirmedSessions.has(sessionId) ? 'live' : 'unverifiable',
    subscribe: dispatch.subscribe,
    subscribeSession: dispatch.subscribeSession,
    stop
  }
}

export function getStructuredAgentSessionStatusFeed(
  target: RuntimeClientTarget
): StructuredAgentSessionStatusFeedOwner {
  const key = structuredAgentSessionStatusFeedKey(target)
  let owner = owners.get(key)
  if (!owner) {
    owner = createOwner(target)
    owners.set(key, owner)
  }
  return owner
}

export function resetStructuredAgentSessionStatusFeedsForTests(): void {
  // Stop subscriptions/reconnects before clearing map or they reopen unheld streams in the next test.
  for (const owner of owners.values()) {
    owner.stop()
  }
  owners.clear()
}
