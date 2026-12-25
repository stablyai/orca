import type { BotOthersWorkScope } from '../../../../src/shared/bots/sharing/bot-others-work'
import type { PhoneAsk } from './phone-needs-you-asks'

/** An ask that is someone else's work (`BotOthersWorkScope`): their waiting chat, or a worker of
 *  their Run. The panel lists it; its count leaves it out. */
export function isOthersAsk(ask: Pick<PhoneAsk, 'open'>, scope: BotOthersWorkScope): boolean {
  const open = ask.open
  if (open && 'chat' in open) {
    return scope.hasChat(open.chat.chatId)
  }
  if (open && 'worker' in open) {
    return open.worker.dispatchId !== undefined && scope.hasDispatch(open.worker.dispatchId)
  }
  return false
}
