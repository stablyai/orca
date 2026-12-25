// A request sent with `--chat new` runs in a chat of its own in the receiving bot's home. It acts for
// whom the request is for, lists for the teammate whose agent sent it, and is closed again when the
// request went nowhere.
import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import {
  closeBotSession,
  requireStructuredHost,
  startBotSession
} from '../../../../../bots/bot-chat-session'
import { resolveBotChatParentForNewChat } from '../../../../../bots/bot-chat-parent'
import { showBotSessionTab } from '../../../../../bots/bot-session-tab-show'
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
  sessionId?: string
): Promise<string> {
  const startedSessionId = await startBotSession(runtime, bot, {
    ...(sessionId ? { sessionId } : {}),
    background: true,
    actsFor: {
      actsFor: record.askers,
      ...(record.triggeredBy ? { triggeredBy: record.triggeredBy } : {}),
      ...(teammate ? { listHolder: teammateTabListKey({ botId: bot.id, ...teammate }) } : {})
    }
  })
  const title = botRequestChatTitle(record, from, bot.id, subject)
  await (
    await requireStructuredHost(runtime)
  )
    .setUserConversationName(startedSessionId, title, 'rename')
    .catch((error: unknown) => console.warn('[bots] could not name a request conversation', error))
  return startedSessionId
}

/** Admits a reserved request into a chat of its own; when it goes nowhere the chat is closed again
 *  and the reservation given back. The chat gets a tab in the bot's home and lists under the bot like
 *  a chat opened from the tab bar, whoever it acts for: the owner's Orca holds it either way, in the
 *  list of the `teammate` who sent it, else the owner's. */
export async function admitInNewChat(
  runtime: OrcaRuntimeService,
  bot: Bot,
  record: BotRequestRecord,
  from: string,
  subject: string,
  teammate: { accountId: string } | undefined,
  reservation: {
    reserve: () => { kind: 'reserved' } | { kind: 'blocked'; receipt: unknown }
    admit: (address: string) => { sent: boolean; receipt: unknown }
    release: () => void
    parent?: { raw: string | undefined; callerSessionId: string | null | undefined }
  }
): Promise<unknown> {
  const parentChatId =
    reservation.parent?.raw !== undefined
      ? await resolveBotChatParentForNewChat(
          runtime,
          bot,
          reservation.parent.raw,
          reservation.parent.callerSessionId
        )
      : undefined
  const reserved = reservation.reserve()
  if (reserved.kind !== 'reserved') {
    return reserved.receipt
  }
  const db = parentChatId ? runtime.getOrchestrationDb() : null
  const preallocatedSessionId = parentChatId ? randomUUID() : undefined
  if (parentChatId && db && preallocatedSessionId) {
    try {
      db.botChatParents.setBotChatParent(bot.id, preallocatedSessionId, parentChatId)
    } catch (error) {
      reservation.release()
      throw error
    }
  }
  const clearParent = (chatId: string): void => {
    if (!parentChatId || !db) {
      return
    }
    try {
      db.botChatParents.setBotChatParent(bot.id, chatId, null)
    } catch (clearError) {
      console.warn('[bots] could not clear parent chat link after failed request', clearError)
    }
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
      preallocatedSessionId
    )
  } catch (error) {
    try {
      if (preallocatedSessionId) {
        clearParent(preallocatedSessionId)
      }
    } finally {
      reservation.release()
    }
    throw error
  }
  const close = () =>
    closeBotSession(runtime, sessionId, 'bot-request-refused').catch((error: unknown) =>
      console.warn('[bots] could not close an unused request conversation', error)
    )
  const rollbackAdmitted = async (): Promise<void> => {
    try {
      clearParent(sessionId)
    } finally {
      try {
        reservation.release()
      } finally {
        await close()
      }
    }
  }
  let admitted: { sent: boolean; receipt: unknown }
  try {
    admitted = reservation.admit(sessionAddress(sessionId))
  } catch (error) {
    await rollbackAdmitted()
    throw error
  }
  if (!admitted.sent) {
    await rollbackAdmitted()
    return admitted.receipt
  }
  if (parentChatId) {
    runtime.notifyBotsChanged({ botIds: [bot.id], kinds: ['chats'] })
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
  await showBotSessionTab(runtime, bot, sessionId).catch((error: unknown) =>
    console.warn('[bots] could not show a new chat tab', error)
  )
}

export function sessionAddress(sessionId: string): string {
  if (!isOrcaSessionId(sessionId)) {
    throw new OrchestrationError('bot_not_found', 'That bot has no conversation to mail.')
  }
  return formatOrcaSessionAddress(sessionId)
}
