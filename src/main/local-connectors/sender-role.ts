// Who may ask an assistant, answer its prompts or share files on a local connector.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { ConnectorSource } from '../../shared/connectors/external-conversation-link'

export type SenderRole = 'owner' | 'member'

/** What someone who may not is told, in every local connector. */
export const refusedText = (action: string): string =>
  `Only the bot’s owner and people they added can ${action}. Ask the owner to add you.`

export function localSenderRole(
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  sender: string
): SenderRole | null {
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

/** Whether a human sender's attachments in a group chat may be included or downloaded. */
export const canIncludeLocalGroupAttachments = (
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  chatId: string,
  senderId: string
): boolean =>
  localSenderRole(bot, source, workspaceId, owner, senderId) !== null ||
  localGroupAllowed(bot, source, workspaceId, chatId)

/** Marks a quoted message whose author may not ask here, by id: a bot needs its own Who can ask entry. */
export const quotedAuthorAccess = (
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  chatId: string,
  author: { id?: string; fromBot: boolean }
): { noAccess?: true } => {
  const mayAsk =
    author.id &&
    (author.fromBot
      ? localSenderRole(bot, source, workspaceId, null, author.id)
      : canIncludeLocalGroupAttachments(bot, source, workspaceId, owner, chatId, author.id))
  return mayAsk ? {} : { noAccess: true }
}

// Matches Slack/Discord (owner-controls.ts): owner or invited Who-can-ask members may answer prompts or stop turns.
export const canActOnLocalConversation = (
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  sender: string
): boolean => localSenderRole(bot, source, workspaceId, owner, sender) !== null
