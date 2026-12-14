import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationSeam } from './external-conversation-seam'
import type { ConnectorStartInput, ConversationKey, Delivery } from './external-conversation-types'
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { ConnectorSource } from '../../shared/connectors/external-conversation-link'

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
    (m) => botMemberSource(m) === source && m.id === sender && m.workspaceId === workspaceId
  )
    ? 'member'
    : null
}

export async function deliverLocalMessage(
  seam: Pick<ExternalConversationSeam, 'start' | 'send' | 'linkedChat'>,
  host: ExternalConversationHost,
  key: ConversationKey,
  id: string,
  input: ConnectorStartInput,
  newThread = false
): Promise<Delivery> {
  if (!newThread && seam.linkedChat?.(key)) {
    try {
      const sent = await seam.send(host, key, id, {
        text: input.prompt,
        asker: input.asker,
        reply: input.reply
      })
      if (sent.outcome !== 'refused' || sent.reason !== 'chat_gone') {
        return sent
      }
    } catch (error) {
      if (!(error instanceof Error && error.message === 'external_conversation_not_found')) {
        throw error
      }
    }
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
