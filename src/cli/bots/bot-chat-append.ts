// `orca bot chat append`: appends visible Markdown to a bot chat idempotently without starting a turn (#46357).

import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots } from './bot'
import {
  isSilentChatNoticeRole,
  SILENT_CHAT_NOTICE_ROLES
} from '../../shared/native-chat/transcript/notices/silent-chat-notice'

type BotChatAppendResult = {
  bot: string
  chat: string
  sessionId: string
  id: string
  itemId: string
  role: 'user' | 'bot' | 'note'
  deduped: boolean
}

export const BOT_CHAT_APPEND_HANDLERS: Record<string, CommandHandler> = {
  'bot chat append': async ({ flags, client, cwd, json }) => {
    const bot = getPresentStringFlag(flags, 'bot')
    const chat = getRequiredStringFlag(flags, 'chat')
    const role = getRequiredStringFlag(flags, 'role')
    if (!isSilentChatNoticeRole(role)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--role must be one of: ${SILENT_CHAT_NOTICE_ROLES.join(', ')}`
      )
    }
    const id = getRequiredStringFlag(flags, 'id')
    const text = await readTextOrFileFlag(flags, cwd, 'text', true)
    if (!text || !text.trim()) {
      throw new RuntimeClientError('invalid_argument', 'Missing --text or --text-file')
    }
    const label = getOptionalStringFlag(flags, 'label')
    const result = await callBots<BotChatAppendResult>(client, 'bots.chat.append', {
      ...callerChat(),
      ...(bot ? { bot } : {}),
      chat,
      role,
      text,
      id,
      ...(label ? { label } : {})
    })
    printResult(result, json, (value) =>
      value.deduped
        ? `Already appended (${value.id}) in ${value.bot}'s ${value.chat} chat.`
        : `Appended ${value.role} notice (${value.id}) to ${value.bot}'s ${value.chat} chat.`
    )
  }
}
