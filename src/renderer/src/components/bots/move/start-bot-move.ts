import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import type { BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import { runBotMove } from './bot-move-runs'
import { botMovedText } from './bot-move-words'

/** Starts a move and says in this window that the bot is there. All else is said above its message box. */
export async function startBotMove(t: Translate, name: string, params: BotMoveStart) {
  const end = await runBotMove(params)
  if (end.result === 'moved') {
    toast.success(botMovedText(t, name, params))
  }
}
