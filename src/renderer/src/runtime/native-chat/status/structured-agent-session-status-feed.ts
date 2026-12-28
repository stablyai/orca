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
  AgentSessionChatPlacesState,
  type AgentSessionChatPlacesSnapshot
} from '#shared/agent-session/conversation-naming/agent-session-chat-places'
import {
  AgentSessionAssociationObservation,
  applyAgentSessionStatusEvent,
  revokeAgentSessionStatusLiveInPlace,
  type AgentSessionStatusSnapshot
} from '../../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import { AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/view/agent-session-attention-capabilities'
import { agentSessionStatusSleptAt } from '../../../../../shared/agent-session/view/agent-session-status-slept-at'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import {
  onRuntimeEnvironmentRevisionsChanged,
  onRuntimeEnvironmentsRetired
} from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  readSharedBotHosts,
  sharedBotHostFor,
  subscribeSharedBotHosts
} from '../../hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeStructuredAgentSessionStatus } from '../requests/structured-agent-session-subscriptions'
import { holdUntilRelayedHostFollowable } from '../../hosts/relayed-wsl-hosts/relayed-wsl-host-follow-hold'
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
  /** Interned saved-chat places updated in place; compare `subscribeChatPlaces` / `getChatPlacesRevision` for changes. */
  getChatPlacesSnapshot: () => AgentSessionChatPlacesSnapshot
  getChatPlacesRevision: () => number
  getAssociationRevision: () => number
  getSessionSleepState: (sessionId: string) => number | null | undefined
  getNamingActive: (sessionId: string) => boolean | null
  getSessionObservation: (sessionId: string) => 'live' | 'unverifiable'
  /** Host-wide readers; each update says which sessions it touched. */
  subscribe: (listener: (change: StructuredAgentSessionStatusChange) => void) => () => void
  /** Palette readers: wakes only on real membership, name, place, support or identity changes. */
  subscribeChatPlaces: (
    listener: (change: StructuredAgentSessionStatusChange) => void
  ) => () => void
  /** Per-chat readers wake only for updates touching their session. */
  subscribeSession: (sessionId: string, listener: () => void) => () => void
}

const RECONNECT_MAX_DELAY_MS = 5_000

/** `stop` and `discardPlaces` are the map's own lifecycle hooks, not part of the reader contract. */
type OwnedStatusFeed = StructuredAgentSessionStatusFeedOwner & {
  stop: () => void
  discardPlaces: () => void
}

const owners = new Map<string, OwnedStatusFeed>()

export function structuredAgentSessionStatusFeedKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

function createChatPlaceTracker(target: RuntimeClientTarget) {
  const state = new AgentSessionChatPlacesState()
  const listeners = new Set<(change: StructuredAgentSessionStatusChange) => void>()
  let revision = 0
  let awaitingFirstNaming = false
  let lastRuntimeId: string | null = null

  const emit = (change: StructuredAgentSessionStatusChange): void => {
    revision += 1
    for (const listener of Array.from(listeners)) {
      if (listeners.has(listener)) {
        listener(change)
      }
    }
  }
  const discard = (): void => {
    lastRuntimeId = null
    if (state.discard()) {
      emit(null)
    }
  }
  return {
    getSnapshot: () => state.getSnapshot(),
    getRevision: () => revision,
    subscribe: (listener: (change: StructuredAgentSessionStatusChange) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    markFreshSubscription: () => {
      awaitingFirstNaming = true
    },
    discard,
    beginEvent: (event: AgentSessionStatusEvent, runtimeId?: string) => {
      let wholeHost = false
      const changed: string[] = []
      const markChanged = (sessionId: string): void => {
        if (!wholeHost) {
          changed.push(sessionId)
        }
      }
      if (typeof runtimeId === 'string' && runtimeId.length > 0) {
        if (lastRuntimeId !== null && lastRuntimeId !== runtimeId) {
          wholeHost = state.discard()
        }
        lastRuntimeId = runtimeId
      }
      const firstNamingForSubscription =
        event.type === 'snapshot' && event.namingActiveSessionIds !== undefined
          ? awaitingFirstNaming
          : false
      if (event.type === 'snapshot' && event.namingActiveSessionIds !== undefined) {
        awaitingFirstNaming = false
      }
      const allowPlaces = target.kind !== 'environment' || sharedBotHostFor(target) === null
      if (
        state.applyEvent(event, {
          firstNamingForSubscription,
          allowPlaces,
          onChangedId: markChanged
        }).wholeHost
      ) {
        wholeHost = true
      }
      return {
        onNameChanged: (sessionId: string) => {
          if (state.getSnapshot().supported) {
            markChanged(sessionId)
          }
        },
        finish: () => {
          if (wholeHost) {
            emit(null)
          } else if (changed.length > 0) {
            emit(new Set(changed))
          }
        }
      }
    }
  }
}

function createOwner(target: RuntimeClientTarget): OwnedStatusFeed {
  // Updated in place like a keyed entity store: one session's change must not copy every retained summary.
  const snapshot = new Map<string, AgentSessionStatusSummary>()
  const names = new Map<string, AgentSessionConversationName>()
  let namingRevision = 0
  const places = createChatPlaceTracker(target)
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

  const applyEvent = (event: AgentSessionStatusEvent, runtimeId?: string): void => {
    if (
      event.type !== 'snapshot' &&
      event.type !== 'status' &&
      !(event.type === 'removed' && Array.isArray(event.sessionIds))
    ) {
      return
    }
    const touched = new Set<string>()
    let wholeHost = false
    const placeUpdate = places.beginEvent(event, runtimeId)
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
    } else {
      for (const sessionId of event.sessionIds) {
        confirmedSessions.delete(sessionId)
        knownSleep.delete(sessionId)
      }
    }
    associations.observe(event)
    // Mutate in place with a revision counter so a single rename never clones tens of thousands of entries.
    if (applyAgentSessionConversationNames(names, event, placeUpdate.onNameChanged)) {
      namingRevision += 1
    }
    for (const sessionId of applyAgentSessionStatusEvent(snapshot, event)) {
      touched.add(sessionId)
    }
    emit(wholeHost ? null : touched)
    placeUpdate.finish()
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
    namingActiveSessionIds = null
    confirmedSessions.clear()
    revokeAgentSessionStatusLiveInPlace(snapshot)
    emit(null)
    dropHandle()
    scheduleReconnect(generation)
  }
  const subscribeToHost = (candidate: number): void => {
    places.markFreshSubscription()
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
    if (sharedBotHostFor(target) !== null) {
      places.discard()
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
        if (!supported) {
          places.discard()
        }
        // Unsupported method is final to avoid endless relay probes; failed capability probes remain retryable.
        if (supported) {
          subscribeToHost(candidate)
          return
        }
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
    getChatPlacesSnapshot: places.getSnapshot,
    getChatPlacesRevision: places.getRevision,
    getAssociationRevision: () => associations.revision,
    getSessionSleepState: (sessionId) => {
      const known = knownSleep.get(sessionId)
      return known !== undefined ? known : sleepResolved ? null : undefined
    },
    getNamingActive: (sessionId) => namingActiveSessionIds?.has(sessionId) ?? null,
    getSessionObservation: (sessionId) =>
      confirmedSessions.has(sessionId) ? 'live' : 'unverifiable',
    subscribe: dispatch.subscribe,
    subscribeChatPlaces: places.subscribe,
    subscribeSession: dispatch.subscribeSession,
    stop,
    discardPlaces: places.discard
  }
}

function discardEnvironmentPlaces(environmentId: string): void {
  owners.get(`environment:${environmentId}`)?.discardPlaces()
}

onRuntimeEnvironmentsRetired((ids) => ids.forEach(discardEnvironmentPlaces))
onRuntimeEnvironmentRevisionsChanged((ids) => ids.forEach(discardEnvironmentPlaces))

let knownSharedHostIds = new Set(readSharedBotHosts().map((view) => view.environmentId))
subscribeSharedBotHosts(() => {
  const next = new Set(readSharedBotHosts().map((view) => view.environmentId))
  for (const id of knownSharedHostIds) {
    if (!next.has(id)) {
      discardEnvironmentPlaces(id)
    }
  }
  for (const id of next) {
    if (!knownSharedHostIds.has(id)) {
      discardEnvironmentPlaces(id)
    }
  }
  knownSharedHostIds = next
})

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
  knownSharedHostIds = new Set(readSharedBotHosts().map((view) => view.environmentId))
}
