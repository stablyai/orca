// The runtime's question re-checks: off unless ORCA_BOT_ASK_RECHECK=1, until transport and
// no-connector-post evidence from a dev build turns them on.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botChatTakingMailNow } from '../runtime/rpc/methods/bots-chats'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { pausedBotChatHoldsMail } from './bot-paused-mail'
import { BotItemAskRechecks } from './bot-item-ask-recheck'

export function botAskRechecksEnabled(): boolean {
  return process.env.ORCA_BOT_ASK_RECHECK === '1'
}

const rechecks = new WeakMap<object, BotItemAskRechecks>()

export function runtimeAskRechecks(runtime: OrcaRuntimeService): BotItemAskRechecks {
  const known = rechecks.get(runtime)
  if (known) {
    return known
  }
  const created = new BotItemAskRechecks({
    enabled: botAskRechecksEnabled,
    store: () => runtime.botItems.openedStore(),
    db: () => runtime.getOrchestrationDb(),
    bots: () => (runtime.bots.enabled() ? runtime.bots.list() : []),
    ensureHost: () => runtime.ensureStructuredAgentSessionHost(),
    homeChat: (bot) =>
      bot.chatSessionId
        ? (botChatTakingMailNow(runtime, bot, runtime.botItems.chatRootOf(bot.chatSessionId))
            ?.sessionId ?? null)
        : null,
    holdsMail: (sessionId) => chatHoldsMailPassively(runtime, sessionId),
    notifyArrived: (to) => runtime.notifyMessageArrived(to, 'status'),
    withdrawStale: (mailboxes) => runtime.withdrawStaleChatMail(mailboxes),
    redrive: (sessionId) => runtime.redriveStructuredSessionMail(sessionId),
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

/** A paused bot's chat, or one whose last turn stopped at a usage limit, holds mail. Read from the
 *  host already running, never starting one; a read that fails holds too. */
async function chatHoldsMailPassively(
  runtime: OrcaRuntimeService,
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
