import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationSeam } from './external-conversation-seam'
import type { ConnectorStartInput, ConversationKey, Delivery } from './external-conversation-types'
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorSource } from '../../shared/connectors/external-conversation-link'
import { botPausedSentence } from '../../shared/connectors/connector-failure-copy'

export type LocalConnectorContextLine = {
  userId: string
  name?: string
  text: string
}

export function localConnectorContextItem(
  line: LocalConnectorContextLine,
  role: 'owner' | 'member' | null
): Extract<ConnectorContextItem, { kind: 'earlier' | 'no_access' }> {
  return {
    kind: role ? 'earlier' : 'no_access',
    userId: line.userId,
    ...(line.name ? { name: line.name } : {}),
    text: line.text
  }
}

export function localSenderRole(
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  sender: string
): 'owner' | 'member' | null {
  if (owner && owner === sender) {
    return 'owner'
  }
  return bot.members.some(
    (m) =>
      botMemberSource(m) === source &&
      m.kind !== 'group' &&
      m.id === sender &&
      m.workspaceId === workspaceId
  )
    ? 'member'
    : null
}

/** Whether `chatId` is explicitly listed as an allowed group on this connector workspace. */
export function localGroupAllowed(
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  chatId: string
): boolean {
  return bot.members.some(
    (m) =>
      botMemberSource(m) === source &&
      m.kind === 'group' &&
      m.id === chatId &&
      m.workspaceId === workspaceId
  )
}

export async function deliverLocalMessage(
  seam: Pick<ExternalConversationSeam, 'start' | 'send' | 'linkedChat'>,
  host: ExternalConversationHost,
  key: ConversationKey,
  id: string,
  input: ConnectorStartInput,
  newThread = false,
  rebuildOnReset?: () => Promise<ConnectorStartInput>
): Promise<Delivery> {
  const existing = !newThread ? seam.linkedChat?.(key, input.target.botId) : null
  // A DM link still bound to the bot's Chat moves to its own chat via seam.start (botChatFor).
  if (existing && !(input.target.kind === 'bot' && existing.bot?.kind === 'bot-chat')) {
    try {
      const sent = await seam.send(host, key, id, {
        text: input.prompt,
        asker: input.asker,
        reply: input.reply,
        ...(input.images?.length ? { images: input.images } : {})
      })
      if (sent.outcome !== 'refused' || sent.reason !== 'chat_gone') {
        return sent
      }
    } catch (error) {
      if (!(error instanceof Error && error.message === 'external_conversation_not_found')) {
        throw error
      }
    }
    const fresh = rebuildOnReset ? await rebuildOnReset() : input
    return (await seam.start(host, key, id, fresh)).initial
  }
  return (await seam.start(host, key, id, input)).initial
}

// Matches Slack/Discord (owner-controls.ts): owner or invited Who-can-ask members may answer prompts or stop turns.
export function canActOnLocalConversation(
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  sender: string
): boolean {
  return localSenderRole(bot, source, workspaceId, owner, sender) !== null
}

/** What a sender the bot won't answer is told: a paused bot says so to whoever may ask it, as
 *  Slack does; anyone else learns who can ask. Its connector drops the message either way. */
export function localTurnAwayNotice(
  bot: Pick<Bot, 'name' | 'paused'>,
  role: 'owner' | 'member' | null
): string | null {
  if (bot.paused) {
    return role && botPausedSentence(bot.name, role === 'owner')
  }
  return `Only the owner or invited people can ask ${bot.name}.`
}

/** At most one notice per key an hour; true when this one may go out. */
export function takeLocalNotice(sentAt: Map<string, number>, key: string, now: number): boolean {
  if ((sentAt.get(key) ?? -Infinity) + 3_600_000 > now) {
    return false
  }
  sentAt.set(key, now)
  return true
}
