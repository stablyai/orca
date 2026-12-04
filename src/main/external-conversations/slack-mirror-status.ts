import type { SlackMirrorStatus } from '../../shared/connectors/connector-slack-mirror-contract'
import { slackMirrorAvailable } from '../../shared/connectors/slack-mirror-state'
import type { LinkedConversation } from './external-conversation-links'
import { readSlackMirrorStatus, type SlackMirrorCall } from './slack-mirror-cloud'

const STATUS_TTL_MS = 5 * 60_000

export function slackMirrorStatusReader(input: {
  linked: (sessionId: string) => LinkedConversation | null
  call: (botId: string) => SlackMirrorCall | null
  keep: (linked: LinkedConversation, status: SlackMirrorStatus) => void
}) {
  const cache = new Map<string, { at: number; status: SlackMirrorStatus }>()
  return async (sessionId: string): Promise<SlackMirrorStatus | null> => {
    const linked = input.linked(sessionId)
    if (!linked?.link.bot || !slackMirrorAvailable(linked.link)) {
      return null
    }
    const call = input.call(linked.link.bot.botId)
    if (!call) {
      return null
    }
    const key = `${linked.link.bot.botId}\u0000${linked.link.externalId}`
    const cached = cache.get(key)
    if (cached && Date.now() - cached.at < STATUS_TTL_MS) {
      return cached.status
    }
    const read = await readSlackMirrorStatus(call, linked.link.externalId)
    const current = input.linked(sessionId)
    if (read && current && current.link.externalId === linked.link.externalId) {
      cache.set(key, { at: Date.now(), status: read })
      input.keep(current, read)
    }
    return read
  }
}
