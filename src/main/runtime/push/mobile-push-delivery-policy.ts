import type { RuntimeStore } from '../construction/runtime-store-contract'
import { createHash } from 'node:crypto'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import type { PushSendNotification } from './push-gateway-client'

import {
  isMobilePushDeliveryMode,
  type MobilePushPolicy,
  type MobilePushDeliveryMode
} from '../../../shared/notifications/notification-settings-types'

export function readMobilePushPolicy(saved: MobilePushDeliveryMode | undefined): MobilePushPolicy {
  const override = process.env.ORCA_MOBILE_PUSH_MODE?.trim().toLowerCase()
  const value = override || (saved ?? 'full')
  return {
    mode: isMobilePushDeliveryMode(value) ? value : 'disabled',
    overridden: Boolean(override)
  }
}

export function watchMobilePushMode(
  store: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'>,
  apply: (mode: MobilePushDeliveryMode) => void
): (() => void) | undefined {
  apply(readMobilePushPolicy(store.getSettings().mobilePushMode).mode)
  return store.onSettingsChanged?.((updates, settings) => {
    if ('mobilePushMode' in updates) {
      apply(readMobilePushPolicy(settings.mobilePushMode).mode)
    }
  })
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
