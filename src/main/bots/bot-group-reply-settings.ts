import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { BotGroup } from '../../shared/bots/bot-group'

type ReplySettings = Pick<BotGroup, 'replyMode' | 'responsibility'>

export function updateGroupReplySettings(
  previous: ReplySettings,
  input: Partial<ReplySettings>,
  memberIds: readonly string[]
): ReplySettings {
  if (input.responsibility) {
    const { topics, fallbackBotId } = input.responsibility
    if (
      (fallbackBotId && !memberIds.includes(fallbackBotId)) ||
      topics.some(({ botId }) => !memberIds.includes(botId))
    ) {
      throw new BotFailureError('groupReplierGone')
    }
    return { replyMode: { kind: 'mentions' }, responsibility: input.responsibility }
  }
  if (input.replyMode) {
    if (input.replyMode.kind === 'bot' && !memberIds.includes(input.replyMode.botId)) {
      throw new BotFailureError('groupReplierGone')
    }
    return { replyMode: input.replyMode, responsibility: undefined }
  }
  return { replyMode: previous.replyMode, responsibility: previous.responsibility }
}

export function pruneGroupReplySettings(
  group: Pick<BotGroup, keyof ReplySettings | 'members'>
): ReplySettings {
  const { replyMode, responsibility } = group
  const members = new Set(group.members.map(({ botId }) => botId))
  return {
    replyMode:
      replyMode.kind === 'bot' && !members.has(replyMode.botId) ? { kind: 'mentions' } : replyMode,
    responsibility: responsibility && {
      topics: responsibility.topics.filter(({ botId }) => members.has(botId)),
      fallbackBotId: members.has(responsibility.fallbackBotId ?? '')
        ? responsibility.fallbackBotId
        : undefined
    }
  }
}
