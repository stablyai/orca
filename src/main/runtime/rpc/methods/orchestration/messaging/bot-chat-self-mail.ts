// Whether a bot's mail lands in its own chat: the chats it may not mail, and the wake it may.
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { isBackgroundWakeSender } from '../../../../../../shared/orchestration/mailbox/background-wake-sender'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { ActingMail, ReceivingBot } from './bot-recipient'

/** Whether mail to `receiving` lands in a chat other than the sending one: a new chat always does, and
 *  the bot's name lands in its Home Chat (made on first use). The /clear root names each chat. */
export function toOtherChat(receiving: ReceivingBot, senderSessionId: string | null): boolean {
  if (!senderSessionId || !isOrcaSessionId(senderSessionId)) {
    return false
  }
  if (receiving.newChat) {
    return true
  }
  const home = receiving.via === 'alias' ? receiving.bot.chatSessionId : null
  const chat = receiving.chat ?? home
  if (!chat || !isOrcaSessionId(chat)) {
    return receiving.via === 'alias'
  }
  return canonicalOrcaSessionId(chat) !== canonicalOrcaSessionId(senderSessionId)
}

/** A background job's exit wake to its own chat is that chat's mail, not a request: sent as the chat
 *  (bound to its own chat), or by a local helper with no identity, to an unpaused bot's chat by address. */
export function isOwnBackgroundWake(
  { from, pairedSender, pairedDevice, params }: ActingMail,
  receiving: ReceivingBot,
  callerSessionId: string | undefined
): boolean {
  const type = params?.type ?? 'status'
  if (!isBackgroundWakeSender(from) || receiving.via !== 'address' || receiving.newChat) {
    return false
  }
  // A wake tells the chat its job ended; a handoff or new work goes through the bot's policy.
  if (type !== 'question' && type !== 'status') {
    return false
  }
  return callerSessionId
    ? receiving.chat !== null && !toOtherChat(receiving, callerSessionId)
    : !pairedSender && !pairedDevice && !receiving.bot.paused
}
