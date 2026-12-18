import { createHash } from 'node:crypto'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import type { PushSendNotification } from './push-gateway-client'
import {
  isMobilePushMode,
  type MobilePushMode
} from '../../../shared/notifications/notification-settings-types'

export type MobilePushDeliveryMode = MobilePushMode

/** The host environment's mode, or null when Settings decides; an unrecognized value disables push. */
export function parseMobilePushDeliveryModeOverride(
  env: NodeJS.ProcessEnv = process.env
): MobilePushDeliveryMode | null {
  const value = env.ORCA_MOBILE_PUSH_MODE?.trim().toLowerCase()
  if (!value) {
    return null
  }
  return isMobilePushMode(value) ? value : 'disabled'
}

/** Like the parser, but warns once per call about an unrecognized value; for the push service. */
export function readMobilePushDeliveryModeOverride(
  env: NodeJS.ProcessEnv = process.env
): MobilePushDeliveryMode | null {
  const mode = parseMobilePushDeliveryModeOverride(env)
  if (mode === 'disabled' && env.ORCA_MOBILE_PUSH_MODE?.trim().toLowerCase() !== 'disabled') {
    console.warn('[push] Invalid ORCA_MOBILE_PUSH_MODE; push delivery disabled')
  }
  return mode
}

/** Absent or blank means Full; any other unrecognized saved value fails closed, like the environment. */
export function resolveMobilePushDeliveryMode(
  override: MobilePushDeliveryMode | null,
  saved: unknown
): MobilePushDeliveryMode {
  if (override) {
    return override
  }
  if (saved === undefined || saved === null || saved === '') {
    return 'full'
  }
  return isMobilePushMode(saved) ? saved : 'disabled'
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

const SENT_ALERT_MODE_LIMIT = 512

/** Remembers the mode recent alerts went out under, so a dismiss carries the id form the phone holds. */
export class SentMobilePushAlertModes {
  private readonly modes = new Map<string, MobilePushDeliveryMode>()

  record(notificationId: string, mode: MobilePushDeliveryMode): void {
    this.modes.delete(notificationId)
    this.modes.set(notificationId, mode)
    if (this.modes.size > SENT_ALERT_MODE_LIMIT) {
      const oldest = this.modes.keys().next().value
      if (oldest !== undefined) {
        this.modes.delete(oldest)
      }
    }
  }

  /** Redacted never sends a raw id, so a Full alert dismissed after switching to Redacted stays on the phone. */
  dismissNotificationId(notificationId: string, current: MobilePushDeliveryMode): string {
    return current === 'redacted' || this.modes.get(notificationId) === 'redacted'
      ? redactedMobilePushNotificationId(notificationId)
      : notificationId
  }
}
