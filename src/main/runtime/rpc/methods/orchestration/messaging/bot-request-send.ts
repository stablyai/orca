import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import type { BotItemBotActor } from '../../../../../bots/bot-items-input'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import type { RpcContext } from '../../../core'
import { writerOf } from '../../bots-items-write-support'
import { botAddressReach, readActingSender, receivingBot, type ActingMail } from './bot-recipient'
import { sendBotRequest, type SendBotRequestArgs } from './bot-request-admission'
import { statusNoteInstead } from './bot-status-note'

/** Mail that reaches a bot, by any address, is held to who the sending turn is for; null for other mail. */
export async function sendToBot(
  context: RpcContext,
  mail: ActingMail & {
    params: SendBotRequestArgs['params']
    from: string
    to: string
    routing: { run: RunRow | undefined }
    /** `--chat new`: the request opens a new chat on the receiving bot. */
    newChat?: boolean
    /** Chosen by the sender (an item made for another bot), so it can find the mail it sent. */
    messageId?: string
    /** The recipient isn't woken until the caller runs `nudge`: an item it names is made first. */
    holdNudge?: boolean
  } & Pick<SendBotRequestArgs, 'senderSnapshot' | 'pairedSender' | 'images' | 'onAdmitted'>
): Promise<{ receipt: unknown; nudge: () => void } | null> {
  const { runtime } = context
  const db = runtime.getOrchestrationDb()
  const reach = botAddressReach(runtime, db, mail.to, mail.sender)
  const found = await receivingBot(runtime, reach, mail.to)
  if (!found) {
    return null
  }
  const receiving = mail.newChat ? { ...found, newChat: true } : found
  const callerSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (mail.to.includes('bot-group-member-') && !isBotGroupMemberSession(callerSessionId)) {
    throw new Error(
      'Group bot sessions accept peer requests only from current members of their own group.'
    )
  }
  const acting = await readActingSender(runtime, db, callerSessionId, mail, receiving)
  if (!acting) {
    return null
  }
  const itemHandoff = mail.newChat && mail.params.item !== undefined
  let itemOwner: BotItemBotActor | undefined
  if (itemHandoff) {
    if (mail.params.type !== 'handoff' || acting.worker || acting.bot?.id !== receiving.bot.id) {
      throw new OrchestrationError(
        'invalid_argument',
        'Only a bot can hand off an item to a new chat of its own. Nothing was sent.'
      )
    }
    itemOwner = writerOf({}, context).actor
  }
  const note = await statusNoteInstead(context, mail, acting, receiving)
  if (note) {
    return note
  }
  const held: (() => void)[] = []
  const receipt = await sendBotRequest({
    runtime,
    db,
    ...mail,
    receiving,
    acting,
    itemOwner,
    senderRunId: mail.routing.run?.id,
    senderPaneKey: mail.sender.paneKey ?? undefined,
    recordMutationReceipt: context.recordMutationReceipt,
    ...(mail.holdNudge ? { held } : {})
  })
  return { receipt, nudge: () => held.splice(0).forEach((nudge) => nudge()) }
}
