import { createHash } from 'node:crypto'
import { BoundedMap } from '#shared/collections/bounded-map'
import { allowsMobilePushAlertKind } from '#shared/notifications/mobile-push-alert'
import {
  isNotificationCooldownActive,
  phoneAlertPane,
  reservePhoneAlertCooldown
} from '#shared/notifications/notification-burst-cooldown'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import { NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS } from '../../../shared/rpc-contract/notifications/notifications-params'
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

export const REDACTED_MOBILE_PUSH_NOTIFICATION_ID_PREFIX = 'redacted:'

/**
 * Producer ids encode worktree paths, pane keys, hosts, and automation names; redacted pushes
 * carry an opaque digest instead. Deterministic so a dismiss push still matches its alert on the phone.
 */
export function redactedMobilePushNotificationId(notificationId: string): string {
  return `${REDACTED_MOBILE_PUSH_NOTIFICATION_ID_PREFIX}${createHash('sha256').update(notificationId).digest('hex')}`
}

export function agentPushTurnId(request: NotificationDispatchRequest): string | undefined {
  const at = request.agentAttentionAt
  if (!at || !Number.isSafeInteger(at)) {
    return
  }
  if (request.agentState === 'done') {
    return String(at)
  }
  // The wait clock can stay pinned across prompts. Compare bounded details without sending their text.
  const prompt =
    typeof request.agentPendingPrompt === 'object' ? request.agentPendingPrompt : undefined
  const details = [
    request.agentPrompt,
    request.agentToolName,
    request.agentToolInput,
    prompt && 'question' in prompt ? prompt.question : undefined
  ]
  if (
    details.some(
      (value) =>
        value !== undefined &&
        (typeof value !== 'string' || value.length > NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS)
    )
  ) {
    return
  }
  return createHash('sha256')
    .update(JSON.stringify([at, !!prompt && 'approval' in prompt, ...details]))
    .digest('base64url')
}

export const MAX_PUSH_DELIVERIES = 256

// Local dispatch copies the symbol, while outbound messages only carry the turn ID.
export const phoneQuestion = Symbol('phoneQuestion')
export type PhoneQuestion = { live: Map<string, number>; key: string }

export class PhoneAlertFanout {
  private readonly byKind = new Map<string, number>()
  private readonly all = new Map<string, number>()
  private readonly inputOnly = new Map<string, number>()
  private readonly announced = new BoundedMap<string, true>({ maxEntries: MAX_PUSH_DELIVERIES })
  // A delivered question can outlive the recent attempts when other phones are filtered.
  private readonly live = new Map<string, number>()
  private latestQuestionAt = -Infinity

  prepare(
    scope: string,
    request: NotificationDispatchRequest,
    desktopAllowed: boolean,
    now: number
  ) {
    const { source, agentState } = request
    const subject = JSON.stringify([desktopAllowed, scope])
    // Presence is resolved downstream. Keep a new kind eligible when the user steps away.
    const kind = reservePhoneAlertCooldown(
      this.byKind,
      JSON.stringify([desktopAllowed, source, agentState, scope]),
      request,
      now
    )
    const all = reservePhoneAlertCooldown(this.all, subject, request, now)
    const filtered =
      allowsMobilePushAlertKind({ onlyWhenAgentNeedsInput: true }, source, agentState) &&
      reservePhoneAlertCooldown(this.inputOnly, subject, request, now)
    const admitted = kind || all || filtered
    // Only the execution host has a receipt to retire on a suppressed repeat.
    const at =
      !request.executionHost && phoneAlertPane(request)?.needsInput && request.agentAttentionAt
    if (
      !admitted &&
      (!at || (!this.announced.size && !this.live.size) || at > this.latestQuestionAt)
    ) {
      return
    }
    const agentTurnId = agentPushTurnId(request)
    if (at && agentTurnId) {
      const key = JSON.stringify([scope, request.paneKey, agentState, agentTurnId])
      // A repeat can reach newly eligible phones. Later bursts must retire stale receipts.
      if (admitted) {
        this.announced.set(key, true)
        this.latestQuestionAt = Math.max(at, this.latestQuestionAt)
      } else {
        const retire =
          !isNotificationCooldownActive(this.live.get(key), now) && this.live.delete(key)
        if (!this.announced.delete(key) && !retire) {
          return
        }
      }
      return { agentTurnId, [phoneQuestion]: { live: this.live, key } }
    }
    return admitted ? { agentTurnId } : undefined
  }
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
