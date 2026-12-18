import { randomUUID } from 'node:crypto'
import type {
  MobilePushRegistration,
  MobilePushTestResult
} from '../../../shared/notifications/mobile-push-contract'
import type { PushGatewayResult } from './push-gateway-response'
import type { PushGatewayClient, PushSendResult } from './push-gateway-client'

/** What the phone's "send test notification" reports for the gateway's answer to its one registration. */
export function pushTestResult(
  result: PushGatewayResult<{ results: readonly PushSendResult[] }>,
  registrationId: string
): MobilePushTestResult {
  if (!result.ok) {
    return {
      accepted: false,
      reason: result.reason === 'unreachable' ? 'unavailable' : 'rejected',
      ...clockSkew(result.clockSkewMs)
    }
  }
  const status = result.results.find((entry) => entry.registrationId === registrationId)?.status
  if (status === 'queued') {
    return { accepted: true }
  }
  return {
    accepted: false,
    reason:
      status === 'rate_limited' ? 'rate_limited' : status === 'dead' ? 'not_registered' : 'rejected'
  }
}

/** A wrong host clock blocks the sign-in registration needs, so the phone can say so. */
export function unregisteredTestResult(clockSkewMs: number | null): MobilePushTestResult {
  return { accepted: false, reason: 'not_registered', ...clockSkew(clockSkewMs ?? undefined) }
}

/** Sends an explicit test notification to one mobile device registration. */
export async function sendMobilePushTestNotification(args: {
  client: Pick<PushGatewayClient, 'send' | 'currentClockSkewMs'>
  registration: MobilePushRegistration | undefined
  isMobile: boolean
  /** Read live, so Off chosen during the gateway session wait still stops the send. */
  active: () => boolean
}): Promise<MobilePushTestResult> {
  if (!args.isMobile || !args.registration || args.registration.expiresAt <= Date.now()) {
    return unregisteredTestResult(args.active() ? await args.client.currentClockSkewMs() : null)
  }
  if (!args.active()) {
    return { accepted: false, reason: 'unavailable' }
  }
  const result = await args.client.send({
    registrationIds: [args.registration.registrationId],
    notification: {
      source: 'terminal-bell',
      agentState: null,
      title: 'Test notification',
      body: '',
      notificationId: randomUUID(),
      notificationEpoch: randomUUID(),
      notificationSeq: 0,
      expiresAt: Date.now() + 300_000,
      sound: args.registration.filter.sound !== false
    },
    stillAllowed: args.active
  })
  return pushTestResult(result, args.registration.registrationId)
}

function clockSkew(skewMs: number | undefined): { clockSkewSeconds?: number } {
  return skewMs === undefined ? {} : { clockSkewSeconds: Math.round(skewMs / 1000) }
}
