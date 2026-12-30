import { formatBotTaskHandoff, type BotTask } from '../../../../src/shared/bots/bot-task-handoff'
import { readAgentSessionErrorRefusal } from '../../../../src/shared/agent-session/failures/agent-session-write-failure'
import { translate } from '../../i18n/mobile-i18n'
import { mobileAgentSessionRefusalText } from '../../session/native-chat/agent-session/mobile-agent-session-refusal-text'
import { sendMobileStructuredAgentSessionMessage } from '../../session/native-chat/agent-session/mobile-structured-agent-session-send'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'
import { botFailureMessage } from '../core/bot-failure-message'
import { botSessionStart } from '../core/bot-sheet-operations'
import type { PhoneBot } from '../core/host-bots-operations'
import { readHostBots } from '../core/host-bots-read'
import type { TaskBotComputer } from './task-bot-hosts'
/** One picker's Send. Null for a second tap while its send is out. */
export function createTaskSend() {
  const send = sendTaskToBot.bind(null, structuredSessionOperationId())
  let sending = false
  return (...args: Parameters<typeof send>) => {
    if (sending) {
      return Promise.resolve(null)
    }
    sending = true
    return send(...args).finally(() => void (sending = false))
  }
}
async function sendTaskToBot(
  newChatId: string,
  { client, hostKey }: TaskBotComputer,
  picked: Pick<PhoneBot, 'id' | 'name'>,
  task: BotTask,
  note: string
) {
  const vars = { bot: picked.name }
  const fail = (failure: string) => ({ ok: false as const, failure })
  const hint = translate('bots.sendTask.notSent', "Couldn't send this to {{bot}}. Try again.", vars)
  const message = formatBotTaskHandoff(task, note)
  if (!message) {
    return fail(hint)
  }
  // The pick can be minutes old: the bot may be deleted, paused or out of reach since.
  const options = { failWhenDisconnected: true }
  const read = { ...options, timeoutMs: 10_000, budgetSpansConnect: true }
  const listed = await readHostBots(client, hostKey, read)
  const bot = listed.kind === 'bots' && listed.bots.find((entry) => entry.id === picked.id)
  if (!bot || bot.paused) {
    const reason = translate(
      'bots.sendTask.unavailable',
      "{{bot}} can't take this now. Pick another bot.",
      vars
    )
    return fail(reason)
  }
  let sessionId: string
  try {
    const reply = await botSessionStart.request(client, { botId: bot.id, newChatId }, options)
    sessionId = botSessionStart.interpret(reply).sessionId
  } catch (error) {
    const refusal = readAgentSessionErrorRefusal(error)
    return fail(
      botFailureMessage(error) ??
        (refusal
          ? mobileAgentSessionRefusalText(refusal, translate)
          : translate('bots.chatStartFailed', 'Couldn’t start the chat'))
    )
  }
  let refusalText = ''
  const outcome = await sendMobileStructuredAgentSessionMessage({
    client,
    sessionId,
    // The chat was made just now, so there is no fence read to send with.
    expectedRuntimeFence: null,
    text: message,
    attachments: [],
    clientMessageId: structuredSessionOperationId(),
    onError: (reason) => void (refusalText = reason)
  })
  // An unconfirmed message may have arrived. Open its chat to avoid sending twice.
  return outcome === 'rejected' ? fail(refusalText || hint) : { ok: true as const, bot, sessionId }
}
