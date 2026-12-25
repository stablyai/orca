// A request sent with `--chat new` runs in a chat of its own in the receiving bot's home. It acts for
// whom the request is for, lists for the teammate whose agent sent it, and is closed again when the
// request went nowhere.
import type { Bot } from '../../../../../../shared/bot-types'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  closeBotSession,
  requireStructuredHost,
  startBotSession
} from '../../../../../bots/chats/bot-chat-session'
import { showBotSessionTab } from '../../../../../bots/chats/bot-session-tab-show'
import { botHandoffStartOptions } from '../../../../../bots/chats/bot-handoff-launch-selection'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import {
  botRequestChatTitle,
  type BotRequestRecord
} from '../../../../../bots/requests/bot-request-view'
import { teammateTabListKey } from '../../../../../bots/team-share/teammate-rules'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

/** The chat `--chat new` starts in the bot's home; it acts for whom the request is for. A teammate's
 *  is theirs, in their list, whoever else their sending turn was answering. */
async function requestConversation(
  runtime: OrcaRuntimeService,
  bot: Bot,
  record: BotRequestRecord,
  from: string,
  subject: string,
  teammate: { accountId: string } | undefined,
  launchOptions: Readonly<Record<string, string>> | undefined
): Promise<string> {
  const sessionId = await startBotSession(runtime, bot, {
    background: true,
    launchOptions,
    actsFor: {
      actsFor: record.askers,
      ...(record.triggeredBy ? { triggeredBy: record.triggeredBy } : {}),
      ...(teammate ? { listHolder: teammateTabListKey({ botId: bot.id, ...teammate }) } : {})
    }
  })
  const title = botRequestChatTitle(record, from, bot.id, subject)
  await (
    await requireStructuredHost(runtime)
  ).mutations
    .setUserConversationName(sessionId, title, 'rename')
    .catch((error: unknown) => console.warn('[bots] could not name a request conversation', error))
  return sessionId
}

/** Admits a reserved request into a chat of its own; when it goes nowhere the chat is closed again
 *  and the reservation given back. The chat gets a tab in the bot's home and lists under the bot like
 *  a chat opened from the tab bar, whoever it acts for: the owner's Orca holds it either way, in the
 *  list of the `teammate` who sent it, else the owner's. */
export async function admitInNewChat<Receipt>(
  runtime: OrcaRuntimeService,
  bot: Bot,
  record: BotRequestRecord,
  from: string,
  subject: string,
  teammate: { accountId: string } | undefined,
  reserve: () =>
    | { admit: (address: string) => { sent: boolean; receipt: Receipt }; release: () => void }
    | { sent: false; receipt: Receipt },
  launch?: { model: string; effort?: string; recheck: () => void }
): Promise<Receipt> {
  const launchOptions =
    launch &&
    (await botHandoffStartOptions(
      bot,
      () => runtime.parts.host.requireStore().getSettings(),
      launch,
      async () =>
        (await runtime.parts.chatHost.structuredAgentModelCatalog())?.prepareSaved({
          agent: bot.agent,
          workspacePath: botHomeFolder(bot),
          verifiedOnly: true
        })
    ))
  launch?.recheck()
  // A refusal has no reservation for a concurrent send to mistake for admitted mail.
  const reservation = reserve()
  if ('receipt' in reservation) {
    return reservation.receipt
  }
  let sessionId: string
  try {
    sessionId = await requestConversation(
      runtime,
      bot,
      record,
      from,
      subject,
      teammate,
      launchOptions
    )
  } catch (error) {
    reservation.release()
    throw error
  }
  const close = () =>
    closeBotSession(runtime, sessionId, 'bot-request-refused').catch((error: unknown) =>
      console.warn('[bots] could not close an unused request conversation', error)
    )
  let admitted: { sent: boolean; receipt: Receipt }
  try {
    admitted = reservation.admit(sessionAddress(sessionId))
  } catch (error) {
    reservation.release()
    await close()
    throw error
  }
  if (!admitted.sent) {
    reservation.release()
    await close()
    return admitted.receipt
  }
  await showConversationTab(runtime, bot, sessionId)
  return admitted.receipt
}

/** The request is already delivered, so a tab that can't be shown only leaves the chat in the bot's
 *  Chats, where it was before; reopening it from there publishes the same tab. */
async function showConversationTab(
  runtime: OrcaRuntimeService,
  bot: Bot,
  sessionId: string
): Promise<void> {
  await showBotSessionTab(runtime.parts.chats, bot, sessionId).catch((error: unknown) =>
    console.warn('[bots] could not show a new chat tab', error)
  )
}

export function sessionAddress(sessionId: string): string {
  if (!isOrcaSessionId(sessionId)) {
    throw new OrchestrationError('bot_not_found', 'That bot has no conversation to mail.')
  }
  return formatOrcaSessionAddress(sessionId)
}
