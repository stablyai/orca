// `orca telegram`: Telegram registration on the shared chat-app CLI engine (local host delivery).
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { createChatAppHandlers } from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'
import { telegramStatus } from './telegram-status'

export const TELEGRAM_HANDLERS: Record<string, CommandHandler> = {
  'telegram status': telegramStatus,
  ...createChatAppHandlers({
    source: 'telegram',
    command: 'telegram',
    verbs: ['find', 'read', 'post', 'attach'],
    attachMode: 'local-file',
    refOf: (verb, flags, refFlag) =>
      verb === 'find' ? getPresentStringFlag(flags, refFlag) : getRequiredStringFlag(flags, refFlag)
  })
}
