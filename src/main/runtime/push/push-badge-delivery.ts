// Sends Needs-You badge count batches to the push gateway and reconciles dead/accepted registrations.
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import type { PushGatewayClient } from './push-gateway-client'
import { MAX_REGISTRATIONS_PER_SEND } from './push-dispatcher'
import {
  dropDeadPushRegistrations,
  livePushTargets,
  type PushDispatcherRegistry
} from './push-target-registry'

export async function deliverBadgeBatches(args: {
  client: Pick<PushGatewayClient, 'send'>
  registry: PushDispatcherRegistry
  accepted: Map<string, number>
  reregistered: ReadonlySet<string>
  stale: readonly { deviceId: string; registration: MobilePushRegistration }[]
  count: number
  epoch: string
  nextSeq: () => number
  /** Checked before each send and after each reply, so a stopped run neither sends nor records. */
  cancelled?: () => boolean
}): Promise<'ok' | 'retry' | 'refused'> {
  let retry = false
  for (let start = 0; start < args.stale.length; start += MAX_REGISTRATIONS_PER_SEND) {
    if (args.cancelled?.()) {
      return 'ok'
    }
    const batch = args.stale.slice(start, start + MAX_REGISTRATIONS_PER_SEND)
    // The gateway may store this count even when its push fails, so the old one is no longer known.
    batch.forEach((target) => args.accepted.delete(target.registration.registrationId))
    const result = await args.client.send({
      registrationIds: batch.map((target) => target.registration.registrationId),
      notification: {
        kind: 'badge',
        badge: args.count,
        notificationEpoch: args.epoch,
        notificationSeq: args.nextSeq(),
        source: 'agent-task-complete',
        agentState: null,
        title: 'Orca',
        body: ''
      },
      // Also stops an attempt that starts after a session wait or 401 re-auth.
      stillAllowed: () => !args.cancelled?.()
    })
    const cancelled = args.cancelled?.() === true
    if (!result.ok) {
      if (cancelled) {
        return 'ok'
      }
      if (result.reason === 'rejected') {
        return 'refused'
      }
      retry = true
      continue
    }
    // A run stopped meanwhile must not record its count: Off may have cleared the badge since.
    for (const entry of cancelled ? [] : result.results) {
      if (entry.status === 'queued' && !args.reregistered.has(entry.registrationId)) {
        args.accepted.set(entry.registrationId, args.count)
      } else if (entry.status !== 'queued' && entry.status !== 'dead') {
        retry = true
      }
    }
    dropDeadPushRegistrations(args.registry, batch, result.results)
    if (cancelled) {
      return 'ok'
    }
  }
  return retry ? 'retry' : 'ok'
}

export function liveBadgeTargets(registry: PushDispatcherRegistry, now: number) {
  return livePushTargets(registry.listDevices(), now).filter(
    (target) => target.registration.filter.badge === true
  )
}

/** Sends a zero count to every live badge registration once, without tracking or retries; never throws. */
export async function clearBadgeShare(args: {
  client: Pick<PushGatewayClient, 'send'>
  registry: PushDispatcherRegistry
  epoch: string
  nextSeq: () => number
  cancelled: () => boolean
}): Promise<void> {
  const live = liveBadgeTargets(args.registry, Date.now())
  if (live.length === 0) {
    return
  }
  await deliverBadgeBatches({
    ...args,
    accepted: new Map(),
    reregistered: new Set(),
    stale: live,
    count: 0
  }).catch((error: unknown) =>
    console.warn('[push] Failed to clear the Needs You badge count:', error)
  )
}
