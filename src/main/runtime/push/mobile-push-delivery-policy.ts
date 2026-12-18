import { createHash } from 'node:crypto'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import type { PushSendNotification } from './push-gateway-client'
import {
  isMobilePushMode,
  type MobilePushMode
} from '../../../shared/notifications/notification-settings-types'

export type MobilePushDeliveryMode = MobilePushMode

/** The host environment's mode, or null when Settings decides; an unrecognized value disables push. */
export function readMobilePushDeliveryModeOverride(
  env: NodeJS.ProcessEnv = process.env
): MobilePushDeliveryMode | null {
  const value = env.ORCA_MOBILE_PUSH_MODE?.trim().toLowerCase()
  if (!value) {
    return null
  }
  if (isMobilePushMode(value)) {
    return value
  }
  console.warn('[push] Invalid ORCA_MOBILE_PUSH_MODE; push delivery disabled')
  return 'disabled'
}

export function resolveMobilePushDeliveryMode(
  override: MobilePushDeliveryMode | null,
  saved: unknown
): MobilePushDeliveryMode {
  return override ?? (isMobilePushMode(saved) ? saved : 'full')
}

const MOBILE_PUSH_MODE_PRIVACY_RANK: Record<MobilePushDeliveryMode, number> = {
  full: 0,
  redacted: 1,
  disabled: 2
}

/** A payload built under one mode may still go out only if the mode has not since become more private. */
export function mobilePushPayloadStillAllowed(
  builtUnder: MobilePushDeliveryMode,
  current: MobilePushDeliveryMode
): boolean {
  return (
    current !== 'disabled' &&
    MOBILE_PUSH_MODE_PRIVACY_RANK[current] <= MOBILE_PUSH_MODE_PRIVACY_RANK[builtUnder]
  )
}

export const REDACTED_MOBILE_PUSH_NOTIFICATION_ID_PREFIX = 'redacted:'

/**
 * Producer ids encode worktree paths, pane keys, hosts, and automation names; redacted pushes
 * carry an opaque digest instead. Deterministic so a dismiss push still matches its alert on the phone.
 */
export function redactedMobilePushNotificationId(notificationId: string): string {
  return `${REDACTED_MOBILE_PUSH_NOTIFICATION_ID_PREFIX}${createHash('sha256').update(notificationId).digest('hex')}`
}

function redactedMobilePushBody(
  content: Pick<PushSendNotification, 'source' | 'agentState'>
): string {
  if (content.source === 'agent-task-complete') {
    return content.agentState === 'needs-input'
      ? 'An agent needs your attention. Open Orca to view.'
      : 'An agent finished. Open Orca to view.'
  }
  return 'New notification. Open Orca to view.'
}

/** Shapes the outbound push payload according to the host's privacy mode (redacted omits paths/output). */
export function buildMobilePushNotificationPayload(
  mode: MobilePushDeliveryMode,
  event: Extract<MobileNotificationEvent, { type: 'notification' }>,
  content: Omit<
    PushSendNotification,
    'expiresAt' | 'notificationId' | 'worktreeId' | 'paneKey' | 'executionHost'
  >
): PushSendNotification {
  const base = {
    expiresAt: Date.now() + 300_000,
    ...(event.notificationId ? { notificationId: event.notificationId } : {}),
    ...content
  }
  if (mode === 'redacted') {
    return {
      ...base,
      ...(event.notificationId
        ? { notificationId: redactedMobilePushNotificationId(event.notificationId) }
        : {}),
      title: 'Orca',
      body: redactedMobilePushBody(content)
    }
  }
  return {
    ...base,
    ...(event.worktreeId ? { worktreeId: event.worktreeId } : {}),
    ...(event.paneKey ? { paneKey: event.paneKey } : {}),
    ...(event.executionHost ? { executionHost: event.executionHost } : {})
  }
}
