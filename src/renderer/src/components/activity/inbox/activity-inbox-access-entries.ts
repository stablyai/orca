import type { HostAccessRequest } from '@/lib/bot-access-requests'
import type { Bot } from '../../../../../shared/bot-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'

/** A request is a to-do: listed until it is decided or expires, opened or not. */
export function buildAccessEntries(
  requests: readonly HostAccessRequest[],
  bots: readonly Bot[]
): Extract<ActivityInboxEntry, { kind: 'access' }>[] {
  return requests.map((request) => ({
    kind: 'access',
    key: `access:${request.hostId}:${request.requestId}`,
    at: request.createdAt,
    request,
    bot: bots.find((bot) => bot.id === request.botId && bot.hostId === request.hostId) ?? null
  }))
}
