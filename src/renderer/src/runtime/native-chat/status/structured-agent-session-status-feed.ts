// Share one read-only host status stream per target. Retain latest summaries across disconnect and merge fresh snapshots; tab maps own visibility, so this feed retracts only deleted chats' summaries.

import { AGENT_SESSION_WORKSPACE_SLEEP_MARK_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
import type {
  AgentSessionConversationName,
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../../shared/agent-session/agent-session-wire'
import {
  applyAgentSessionConversationNames,
  type AgentSessionConversationNames
} from '../../../../../shared/agent-session/conversation-naming/agent-session-conversation-names'
import {
  AgentSessionAssociationObservation,
  applyAgentSessionStatusEvent,
  revokeAgentSessionStatusLiveInPlace,
  type AgentSessionStatusSnapshot
} from '../../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import { AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/view/agent-session-attention-capabilities'
import { agentSessionStatusSleptAt } from '../../../../../shared/agent-session/view/agent-session-status-slept-at'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeStructuredAgentSessionStatus } from '../requests/structured-agent-session-subscriptions'
import { holdUntilRelayedHostFollowable } from '../../hosts/relayed-wsl-hosts/relayed-wsl-host-follow-hold'
import {
  onRuntimeEnvironmentRevisionsChanged,
  onRuntimeEnvironmentsRetired
} from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  applyStructuredAgentSessionChatPlaces,
  type StructuredAgentSessionChatPlaces,
  type StructuredAgentSessionChatPlacesFold
} from './structured-agent-session-chat-places'
import {
  createStructuredAgentSessionStatusDispatch,
  membershipChanges,
  type StructuredAgentSessionStatusChange
} from './structured-agent-session-status-dispatch'

export type StructuredAgentSessionStatusFeedOwner = {
  activate: () => () => void
  /** The live map, updated in place: read entries, never use its identity as a change signal. */
  getSnapshot: () => AgentSessionStatusSnapshot
  /** Updated in place alongside `getNamingRevision`; read entries, compare `getNamingRevision` for changes. */
  getNamingSnapshot: () => AgentSessionConversationNames
  getNamingRevision: () => number
  /** Saved chats' workspaces and ages; null until the host sends them. */
  getChatPlaces: () => StructuredAgentSessionChatPlaces | null
  /** Wakes when a saved chat arrives, leaves, moves or is renamed, never for its age alone. */
  subscribeChatPlaces: StructuredAgentSessionStatusFeedOwner['subscribe']
  getAssociationRevision: () => number
  getSessionSleepState: (sessionId: string) => number | null | undefined
  getNamingActive: (sessionId: string) => boolean | null
  getSessionObservation: (sessionId: string) => 'live' | 'unverifiable'
  /** Host-wide readers; each update says which sessions it touched. */
  subscribe: (listener: (change: StructuredAgentSessionStatusChange) => void) => () => void
  /** Per-chat readers wake only for updates touching their session. */
  subscribeSession: (sessionId: string, listener: () => void) => () => void
}

const RECONNECT_MAX_DELAY_MS = 5_000

/** `stop` and `dropChatPlaces` are the map's own, not part of the owner contract callers hold. */
type OwnedStatusFeed = StructuredAgentSessionStatusFeedOwner & {
  stop: () => void
  dropChatPlaces: () => void
}

const owners = new Map<string, OwnedStatusFeed>()

export function structuredAgentSessionStatusFeedKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

function createOwner(target: RuntimeClientTarget): OwnedStatusFeed {
  // Updated in place like a keyed entity store: one session's change must not copy every retained summary.
  const snapshot = new Map<string, AgentSessionStatusSummary>()
  const names = new Map<string, AgentSessionConversationName>()
  let namingRevision = 0
  const placesFold: StructuredAgentSessionChatPlacesFold = { places: null, opening: null }
  let placesRuntimeId: string | undefined
  const placesDispatch = createStructuredAgentSessionStatusDispatch()
  const associations = new AgentSessionAssociationObservation()
  let namingActiveSessionIds: Set<string> | null = null
  const confirmedSessions = new Set<string>()
  // Disconnect revokes live execution, but each chat's last Sleep answer still holds.
  const knownSleep = new Map<string, number | null>()
  const dispatch = createStructuredAgentSessionStatusDispatch()
  const emit = dispatch.emit
  const activations = new Set<symbol>()
  let sleepResolved = false
  let generation = 0
  let handle: { unsubscribe: () => void } | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let held: (() => void) | null = null

  const dropChatPlaces = (): void => {
    placesFold.opening = null
    if (placesFold.places) {
      placesFold.places = null
      placesDispatch.emit(null)
    }
  }
  const applyEvent = (event: AgentSessionStatusEvent, runtimeId?: string): void => {
    if (runtimeId && runtimeId !== placesRuntimeId) {
      dropChatPlaces()
      placesRuntimeId = runtimeId
    }
    const touched = new Set<string>()
    let wholeHost = false
    if (event.type === 'snapshot') {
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
    const heldPlaces = placesFold.places
    const placesChanged: string[] = []
    applyStructuredAgentSessionChatPlaces(placesFold, event, placesChanged)
    const { places } = placesFold
    // Mutate in place with a revision counter so a single rename never clones tens of thousands of entries.
    const onRenamed =
      places && places === heldPlaces ? (id: string) => placesChanged.push(id) : undefined
    if (applyAgentSessionConversationNames(names, event, onRenamed)) {
      namingRevision += 1
    }
    for (const sessionId of applyAgentSessionStatusEvent(snapshot, event)) {
      touched.add(sessionId)
    }
    emit(wholeHost ? null : touched)
    if (places !== heldPlaces || placesChanged.length > 0) {
      placesDispatch.emit(places === heldPlaces ? placesChanged : null)
    }
  }
  const active = (candidate: number): boolean => activations.size > 0 && candidate === generation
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
  const loseConnection = (candidate: number): void => {
    if (candidate !== generation) {
      return
    }
    generation += 1
    placesFold.opening = null
    namingActiveSessionIds = null
    confirmedSessions.clear()
    revokeAgentSessionStatusLiveInPlace(snapshot)
    emit(null)
    dropHandle()
    scheduleReconnect(generation)
  }
  const subscribeToHost = (candidate: number): void => {
    void subscribeStructuredAgentSessionStatus(
      target,
      (event, runtimeId) => {
        if (!active(candidate)) {
          return
        }
        if (event.type === 'end') {
          loseConnection(candidate)
          return
        }
        applyEvent(event, runtimeId)
      },
      () => {
        if (active(candidate)) {
          loseConnection(candidate)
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
      .catch(() => loseConnection(candidate))
  }
  open = (): void => {
    const candidate = ++generation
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
        dropChatPlaces()
        console.warn('[structured-session-status] host too old for the status feed', environmentId)
      })
      .catch(() => loseConnection(candidate))
  }
  const stop = (): void => {
    generation += 1
    clearReconnect()
    dropHandle()
    reconnectAttempt = 0
    // Teardown has no active readers; next subscription owns re-confirmation.
    const observed = confirmedSessions.size > 0 || namingActiveSessionIds !== null
    namingActiveSessionIds = null
    placesFold.opening = null
    confirmedSessions.clear()
    // Readers that outlive activation (hooks that activate conditionally) must see lost observation too.
    if (revokeAgentSessionStatusLiveInPlace(snapshot).length > 0 || observed) {
      emit(null)
    }
  }

  return {
    activate: () => {
      const token = Symbol('status-feed')
      activations.add(token)
      if (activations.size === 1) {
        open()
      }
      return () => {
        activations.delete(token)
        if (activations.size === 0) {
          stop()
        }
      }
    },
    getSnapshot: () => snapshot,
    getNamingSnapshot: () => names,
    getNamingRevision: () => namingRevision,
    getChatPlaces: () => placesFold.places,
    subscribeChatPlaces: placesDispatch.subscribe,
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
    stop,
    dropChatPlaces
  }
}

function dropEnvironmentChatPlaces(environmentIds: readonly string[]): void {
  for (const id of environmentIds) {
    owners.get(`environment:${id}`)?.dropChatPlaces()
  }
}
onRuntimeEnvironmentsRetired(dropEnvironmentChatPlaces)
onRuntimeEnvironmentRevisionsChanged(dropEnvironmentChatPlaces)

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
