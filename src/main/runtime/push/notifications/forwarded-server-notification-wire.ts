import {
  isStructuredAttentionOrigin,
  type StructuredAttentionOrigin
} from '#shared/agent-session/view/agent-session-attention'
import {
  AGENT_STATUS_STATES,
  type AgentStatusState
} from '#shared/agent-status/contracts/agent-status-types'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { MobileNotificationDispatchEvent } from '#shared/notifications/mobile-notification-events'
import type { DeliveredNotificationIdentity } from '#shared/notifications/mobile-notification-identity'
import {
  isForwardedNotificationDeliveryId,
  notificationDeliveryId
} from '#shared/notifications/notification-delivery-id'
import { isPlainRecord } from '#shared/validation/plain-record'
import { unscopeSharedFolderWorkspaceKey } from '#shared/workspace/identity/shared-folder-workspace-id'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'

/** Match the push gateway TTL so reconnect catch-up skips stale alerts from long outages. */
export const RECONNECT_CATCHUP_MAX_AGE_MS = 5 * 60_000
/** Cap alerts replayed on a single reconnect so brief outages do not flood paired phones. */
export const RECONNECT_CATCHUP_MAX_NOTIFICATIONS = 5

const FORWARDABLE_SOURCES = ['agent-task-complete', 'terminal-bell', 'plugin'] as const

type ForwardableNotificationSource = (typeof FORWARDABLE_SOURCES)[number]

type RemoteNotificationDispatchWireEvent = {
  type: 'notification'
  source: ForwardableNotificationSource
  title: string
  body: string
  emittedAt?: number
  desktopAllowed?: boolean
  desktopAway?: boolean
  worktreeId?: string
  workspaceExecutionHostId?: ExecutionHostId | null
  paneKey?: string
  executionHost?: string
  notificationId?: string
  notificationSeq?: number
  notificationEpoch?: string
  agentState?: AgentStatusState
  agentTurnId?: string
  attentionKey?: string
  structuredOrigin?: StructuredAttentionOrigin
}

type RemoteNotificationDismissWireEvent = {
  type: 'dismiss'
  notificationId: string
  notificationSeq?: number
  notificationEpoch?: string
}

export type RemoteNotificationWireEvent =
  | RemoteNotificationDispatchWireEvent
  | RemoteNotificationDismissWireEvent

export type ForwardedServerNotificationTarget = {
  dispatch(event: MobileNotificationDispatchEvent): void
  dismiss(notificationId: string): void
  liveDeliveries(): readonly DeliveredNotificationIdentity[]
  retireDelivery(delivery: DeliveredNotificationIdentity): void
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function readOptionalSeq(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function readOptionalTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readWorkspaceExecutionHostId(value: unknown): ExecutionHostId | null | undefined {
  if (value === null) {
    return null
  }
  return typeof value === 'string' ? (parseExecutionHostId(value)?.id ?? undefined) : undefined
}

/** Validates one notification or dismissal frame from a saved server's notification stream. */
export function parseRemoteNotificationEvent(value: unknown): RemoteNotificationWireEvent | null {
  if (!isPlainRecord(value) || typeof value.type !== 'string') {
    return null
  }
  const notificationSeq = readOptionalSeq(value.notificationSeq)
  const notificationEpoch = readOptionalString(value.notificationEpoch)
  if (value.type === 'dismiss') {
    const notificationId = readOptionalString(value.notificationId)
    if (!notificationId) {
      return null
    }
    return {
      type: 'dismiss',
      notificationId,
      ...(notificationSeq !== undefined ? { notificationSeq } : {}),
      ...(notificationEpoch ? { notificationEpoch } : {})
    }
  }
  if (value.type !== 'notification') {
    return null
  }
  const source = FORWARDABLE_SOURCES.find((candidate) => candidate === value.source)
  if (!source || typeof value.title !== 'string' || typeof value.body !== 'string') {
    return null
  }
  const emittedAt = readOptionalTimestamp(value.emittedAt)
  const worktreeId = readOptionalString(value.worktreeId)
  const workspaceExecutionHostId = readWorkspaceExecutionHostId(value.workspaceExecutionHostId)
  const paneKey = readOptionalString(value.paneKey)
  const executionHost = readOptionalString(value.executionHost)
  const notificationId = readOptionalString(value.notificationId)
  const agentState = AGENT_STATUS_STATES.find((candidate) => candidate === value.agentState)
  const agentTurnId = readOptionalString(value.agentTurnId)
  const attentionKey = readOptionalString(value.attentionKey)
  const structuredOrigin = isStructuredAttentionOrigin(value.structuredOrigin)
    ? value.structuredOrigin
    : undefined
  return {
    type: 'notification',
    source,
    title: value.title,
    body: value.body,
    ...(emittedAt !== undefined ? { emittedAt } : {}),
    ...(typeof value.desktopAllowed === 'boolean' ? { desktopAllowed: value.desktopAllowed } : {}),
    ...(typeof value.desktopAway === 'boolean' ? { desktopAway: value.desktopAway } : {}),
    ...(worktreeId ? { worktreeId } : {}),
    ...(workspaceExecutionHostId !== undefined ? { workspaceExecutionHostId } : {}),
    ...(paneKey ? { paneKey } : {}),
    ...(executionHost ? { executionHost } : {}),
    ...(notificationId ? { notificationId } : {}),
    ...(notificationSeq !== undefined ? { notificationSeq } : {}),
    ...(notificationEpoch ? { notificationEpoch } : {}),
    ...(agentState ? { agentState } : {}),
    ...(agentTurnId ? { agentTurnId } : {}),
    ...(attentionKey ? { attentionKey } : {}),
    ...(structuredOrigin ? { structuredOrigin } : {})
  }
}

/** False for mirrored or already-forwarded copies so multi-hop relays never duplicate alerts. */
export function isOriginatedOnRemoteServer(event: RemoteNotificationWireEvent): boolean {
  if (event.type === 'notification' && event.executionHost !== undefined) {
    return false
  }
  if (
    event.notificationId !== undefined &&
    isForwardedNotificationDeliveryId(event.notificationId)
  ) {
    return false
  }
  return true
}

function toForwardedNotificationEvent(
  event: RemoteNotificationDispatchWireEvent,
  environmentId: string,
  now: number
): MobileNotificationDispatchEvent {
  const executionHost = toRuntimeExecutionHostId(environmentId)
  const worktreeId = event.worktreeId
    ? unscopeSharedFolderWorkspaceKey(event.worktreeId)
    : undefined
  const structuredOrigin = event.structuredOrigin
    ? {
        ...event.structuredOrigin,
        scope: {
          ...event.structuredOrigin.scope,
          workspaceId: unscopeSharedFolderWorkspaceKey(event.structuredOrigin.scope.workspaceId)
        }
      }
    : undefined
  return {
    type: 'notification',
    emittedAt: event.emittedAt ?? now,
    source: event.source,
    ...(event.desktopAllowed === false ? { desktopAllowed: false } : {}),
    ...(event.desktopAway !== undefined ? { desktopAway: event.desktopAway } : {}),
    title: event.title,
    body: event.body,
    ...(worktreeId ? { worktreeId } : {}),
    ...(event.workspaceExecutionHostId !== undefined
      ? { workspaceExecutionHostId: event.workspaceExecutionHostId }
      : {}),
    ...(event.paneKey ? { paneKey: toHostSessionPaneKey(event.paneKey) } : {}),
    executionHost,
    ...(event.notificationId
      ? { notificationId: notificationDeliveryId(event.notificationId, executionHost) }
      : {}),
    ...(event.agentState ? { agentState: event.agentState } : {}),
    ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
    ...(event.attentionKey ? { attentionKey: event.attentionKey } : {}),
    ...(structuredOrigin ? { structuredOrigin } : {})
  }
}

/** Keeps all originated dismissals and only the newest recent undismissed alerts on reconnect. */
export function selectReconnectCatchupEvents(
  events: readonly RemoteNotificationWireEvent[],
  now: number
): RemoteNotificationWireEvent[] {
  const originated = events.filter(isOriginatedOnRemoteServer)
  const lastDismissIndex = new Map<string, number>()
  for (let index = 0; index < originated.length; index += 1) {
    const event = originated[index]!
    if (event.type === 'dismiss') {
      lastDismissIndex.set(event.notificationId, index)
    }
  }
  const eligibleNotificationIndices: number[] = []
  for (let index = 0; index < originated.length; index += 1) {
    const event = originated[index]!
    if (event.type !== 'notification') {
      continue
    }
    if (
      event.notificationId !== undefined &&
      (lastDismissIndex.get(event.notificationId) ?? -1) > index
    ) {
      continue
    }
    if (event.emittedAt === undefined || now - event.emittedAt > RECONNECT_CATCHUP_MAX_AGE_MS) {
      continue
    }
    eligibleNotificationIndices.push(index)
  }
  const keptNotificationIndices = new Set(
    eligibleNotificationIndices.slice(-RECONNECT_CATCHUP_MAX_NOTIFICATIONS)
  )
  return originated.filter(
    (event, index) => event.type === 'dismiss' || keptNotificationIndices.has(index)
  )
}

export function deliverForwardedServerNotificationEvent(
  target: ForwardedServerNotificationTarget,
  environmentId: string,
  event: RemoteNotificationWireEvent,
  now: number
): void {
  if (!isOriginatedOnRemoteServer(event)) {
    return
  }
  if (event.type === 'notification') {
    target.dispatch(toForwardedNotificationEvent(event, environmentId, now))
    return
  }
  const wrappedId = notificationDeliveryId(
    event.notificationId,
    toRuntimeExecutionHostId(environmentId)
  )
  const live = target.liveDeliveries().filter((delivery) => delivery.notificationId === wrappedId)
  if (live.length > 0) {
    for (const delivery of live) {
      target.retireDelivery(delivery)
    }
    return
  }
  target.dismiss(wrappedId)
}

/** Retires persisted deliveries dismissed on the source server while this hub was restarted. */
export function retireSurvivingSeedDeliveries(
  target: ForwardedServerNotificationTarget,
  environmentId: string,
  events: readonly RemoteNotificationWireEvent[],
  isSupersededByLive?: (event: RemoteNotificationWireEvent) => boolean
): void {
  const originated = events.filter(isOriginatedOnRemoteServer)
  const lastNotificationIndex = new Map<string, number>()
  const lastDismissIndex = new Map<string, number>()
  for (let index = 0; index < originated.length; index += 1) {
    const event = originated[index]!
    if (event.type === 'dismiss') {
      lastDismissIndex.set(event.notificationId, index)
    } else if (event.notificationId !== undefined) {
      lastNotificationIndex.set(event.notificationId, index)
    }
  }
  const executionHost = toRuntimeExecutionHostId(environmentId)
  const dismissedWrappedIds = new Set<string>()
  for (const [notificationId, dismissIdx] of lastDismissIndex) {
    const dismissEvent = originated[dismissIdx]!
    if (
      !isSupersededByLive?.(dismissEvent) &&
      dismissIdx > (lastNotificationIndex.get(notificationId) ?? -1)
    ) {
      dismissedWrappedIds.add(notificationDeliveryId(notificationId, executionHost))
    }
  }
  if (dismissedWrappedIds.size === 0) {
    return
  }
  for (const delivery of target.liveDeliveries()) {
    if (dismissedWrappedIds.has(delivery.notificationId)) {
      target.retireDelivery(delivery)
    }
  }
}
