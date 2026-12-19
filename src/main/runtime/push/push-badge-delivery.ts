// Sends Needs-You badge count batches to the push gateway and reconciles dead/accepted registrations.
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import type { PushGatewayClient } from './push-gateway-client'
import { MAX_REGISTRATIONS_PER_SEND } from './push-dispatcher'
import { dropDeadPushRegistrations, type PushDispatcherRegistry } from './push-target-registry'

export async function deliverBadgeBatches(args: {
  client: Pick<PushGatewayClient, 'send'>
  registry: PushDispatcherRegistry
  accepted: Map<string, number>
  reregistered: ReadonlySet<string>
  stale: readonly { deviceId: string; registration: MobilePushRegistration }[]
  count: number
  epoch: string
  nextSeq: () => number
}): Promise<'ok' | 'retry' | 'refused'> {
  let retry = false
  for (let start = 0; start < args.stale.length; start += MAX_REGISTRATIONS_PER_SEND) {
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
        title: 'Quibo',
        body: ''
      }
    })
    if (!result.ok) {
      if (result.reason === 'rejected') {
        return 'refused'
      }
      retry = true
      continue
    }
    for (const entry of result.results) {
      if (entry.status === 'queued' && !args.reregistered.has(entry.registrationId)) {
        args.accepted.set(entry.registrationId, args.count)
      } else if (entry.status !== 'queued' && entry.status !== 'dead') {
        retry = true
      }
    }
    dropDeadPushRegistrations(args.registry, batch, result.results)
  }
  return retry ? 'retry' : 'ok'
}
