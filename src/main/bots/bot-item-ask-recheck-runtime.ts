// The runtime's question re-checks: off unless ORCA_BOT_ASK_RECHECK=1, until transport and
// no-connector-post evidence from a dev build turns them on. Off after an enabled run, the wakes
// still open are retired at start and their mail is never handed over.
import { isBotItemAskRecheckMailId } from '../../shared/bots/bot-item-ask-recheck-mail'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botChatTakingMailNow } from '../runtime/rpc/methods/bots-chats'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { pausedBotChatHoldsMail } from './bot-paused-mail'
import { botOfSession } from './bot-session-tabs'
import { BotItemAskRechecks } from './bot-item-ask-recheck'
import { askRecheckSessionOf } from './bot-item-ask-recheck-mailbox'

export function botAskRechecksEnabled(): boolean {
  return process.env.ORCA_BOT_ASK_RECHECK === '1'
}

const rechecks = new WeakMap<object, BotItemAskRechecks>()

export function runtimeAskRechecks(runtime: OrcaRuntimeService): BotItemAskRechecks {
  const known = rechecks.get(runtime)
  if (known) {
    return known
  }
  const root = (sessionId: string) => runtime.botItems.chatRootOf(sessionId)
  const created = new BotItemAskRechecks({
    enabled: botAskRechecksEnabled,
    store: () => runtime.botItems.openedStore(),
    db: () => runtime.getOrchestrationDb(),
    bots: () => (runtime.bots.enabled() ? runtime.bots.list() : []),
    ensureHost: () => runtime.ensureStructuredAgentSessionHost(),
    homeChat: (bot) =>
      bot.chatSessionId
        ? (botChatTakingMailNow(runtime, bot, root(bot.chatSessionId))?.sessionId ?? null)
        : null,
    rootOf: root,
    holdsMail: (sessionId) => chatHoldsMailPassively(runtime, sessionId),
    notifyArrived: (to) => runtime.notifyMessageArrived(to, 'status'),
    withdrawStale: (mailboxes) => runtime.withdrawStaleChatMail(mailboxes),
    redrive: (mailbox) => redriveMailbox(runtime, mailbox),
    chatTitle: (chatId) => runtime.botItems.chatTitleOf(chatId)
  })
  rechecks.set(runtime, created)
  runtime.botItems.onItemsChanged = (uids) => {
    void created.itemsChanged(uids).catch((error: unknown) => {
      console.warn('[bots] items: question re-check after a change failed', error)
    })
  }
  return created
}

/** Whether a direct unread read may show `messageId` now: re-check mail only once proven live. */
export function directMailAdmitted(runtime: OrcaRuntimeService, messageId: string): boolean {
  return (
    !isBotItemAskRecheckMailId(messageId) || runtimeAskRechecks(runtime).admitsDirect(messageId)
  )
}

/** The mailbox's cards and fresh mail handed to whichever chat receives it now (a /clear successor
 *  included), and that chat's queue told to look again. */
function redriveMailbox(runtime: OrcaRuntimeService, mailbox: string): void {
  runtime.withdrawStaleChatMail([mailbox])
  const recorded = askRecheckSessionOf(mailbox)
  const bot = recorded ? botOfSession(runtime.bots, recorded) : null
  const live =
    bot && recorded
      ? botChatTakingMailNow(runtime, bot, runtime.botItems.chatRootOf(recorded))
      : null
  if (live) {
    runtime.redriveStructuredSessionMail(live.sessionId)
    getStructuredAgentSessionHost()?.wakeQueuedMessages(live.sessionId)
  }
}

/** A paused bot's chat, or one whose last turn stopped at a usage limit, holds mail. Read from the
 *  host already running, never starting one; a missing host or a read that fails holds too. */
export async function chatHoldsMailPassively(
  runtime: Parameters<typeof pausedBotChatHoldsMail>[0],
  sessionId: string
): Promise<boolean> {
  if (pausedBotChatHoldsMail(runtime, sessionId)) {
    return true
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return true
  }
  try {
    return await (await host.conversation(sessionId)).journal.queuedMessages.failureHolds()
  } catch {
    return true
  }
}
