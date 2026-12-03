import { createHash } from 'node:crypto'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import type { PushSendNotification } from './push-gateway-client'

export type MobilePushDeliveryMode = 'full' | 'redacted' | 'disabled'

export function readMobilePushDeliveryMode(): MobilePushDeliveryMode {
  const value = process.env.ORCA_MOBILE_PUSH_MODE?.trim().toLowerCase()
  if (!value || value === 'full') {
    return 'full'
  }
  if (value === 'redacted') {
    return 'redacted'
  }
  if (value === 'disabled') {
    return 'disabled'
  }
  console.warn('[push] Invalid ORCA_MOBILE_PUSH_MODE; push delivery disabled')
  return 'disabled'
}

/**
 * Producer ids encode worktree paths, pane keys, hosts, and automation names; redacted pushes
 * carry an opaque digest instead. Deterministic so a dismiss push still matches its alert on the phone.
 */
export function redactedMobilePushNotificationId(notificationId: string): string {
  return `redacted:${createHash('sha256').update(notificationId).digest('hex')}`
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
      body:
        event.source === 'agent-task-complete'
          ? 'An agent finished. Open Orca to view.'
          : 'An agent needs your attention. Open Orca to view.'
    }
  }
  return {
    ...base,
    ...(event.worktreeId ? { worktreeId: event.worktreeId } : {}),
    ...(event.paneKey ? { paneKey: event.paneKey } : {}),
    ...(event.executionHost ? { executionHost: event.executionHost } : {})
  }
}
