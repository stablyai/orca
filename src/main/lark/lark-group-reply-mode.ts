// Centralized group reply-mode resolution for new top-level Feishu/Lark group @mentions.
import { botLarkGroupReplyMode, type Bot } from '../../shared/bot-types'
import {
  DEFAULT_LARK_GROUP_REPLY_MODE,
  type LarkGroupReplyMode
} from '../../shared/connector-bot-lark-contract'

export type LarkGroupReplyModeContext = {
  bot: Pick<Bot, 'larkGroupReplyMode'>
  appId: string
  chatId: string
}

export type LarkGroupReplyModeResolver = (context: LarkGroupReplyModeContext) => LarkGroupReplyMode

/**
 * Resolves the group reply mode for a new main-chat @mention.
 * Future per-group overrides plug in here by (bot, appId, chatId) with fallback to the bot default.
 */
export function resolveLarkGroupReplyMode(context: LarkGroupReplyModeContext): LarkGroupReplyMode {
  return botLarkGroupReplyMode(context.bot)
}

export function normalizeLarkGroupReplyMode(
  mode: LarkGroupReplyMode | undefined
): LarkGroupReplyMode {
  return mode ?? DEFAULT_LARK_GROUP_REPLY_MODE
}

/** Keeps omt_* platform threads in thread mode so replyToMessageId is never a thread ID. */
export function effectiveLarkGroupReplyMode(
  mode: LarkGroupReplyMode | undefined,
  containerId: string
): LarkGroupReplyMode {
  return normalizeLarkGroupReplyMode(mode) === 'main_chat' && !containerId.startsWith('omt_')
    ? 'main_chat'
    : 'thread'
}
