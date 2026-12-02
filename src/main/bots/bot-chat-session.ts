// A bot's sessions are native chats in its home folder; its Chat is the one ongoing one, shared by the owner in Orca and by its direct messages.
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { randomUUID } from 'node:crypto'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import type { Bot } from '../../shared/bot-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { nameNewHome, type BotHomeHost } from './bot-home-chat-name'
export { BOT_CREATED_KICKOFF } from '../../shared/bot-created-kickoff'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost,
  type StructuredSessionTurnOutcome
} from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { StructuredAgentSessionCloseOutcome } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { BotController } from './bot-controller'
import { closeReplacedBotChat, dropReplacedChatMail } from './bot-chat-replacement'
import { carryQueuedMessages, type QueuedCarryHost } from './bot-chat-queued-carry'
import type { TookOverNotice } from '../../shared/native-chat/took-over-notice'
import {
  assertBotRunWanted,
  botMessageBody,
  botRunAdmission,
  type BotRunFields
} from './bot-run-message-body'
import { showBotSessionTab } from './bot-session-tab-show'
import {
  matchesBotSessionTarget,
  preflightBotSessionTarget,
  requireStructuredHost,
  startBotSession,
  validateBotSessionTarget,
  type BotSessionTarget
} from './bot-session-start'

export {
  botMessageBody,
  botOnAgent,
  botWorkspaceSelector,
  closeBotSession,
  matchesBotSessionTarget,
  normalizeBotWorkingDirectory,
  preflightBotSessionTarget,
  requireStructuredHost,
  startBotSession,
  validateBotSessionTarget,
  type BotRunFields,
  type BotSessionTarget
} from './bot-session-start'

export type BotChatHost = StructuredAgentTurnHost &
  BotHomeHost &
  QueuedCarryHost & {
    deps: {
      store: {
        isSessionTabVisible?: (sessionId: string) => boolean
      }
    }
  }

export type BotChatDependencies = {
  bots: Pick<BotController, 'list' | 'setChatSession'>
  /** Installs the native-chat host on first use. */
  host: () => Promise<BotChatHost>
  /** Creates `sessionId` at rest, with its tab, in the bot's home (or `target`); its first message starts it. */
  createChat: (bot: Bot, sessionId: string, target?: BotSessionTarget) => Promise<void>
  /** Resolves and checks create-support for `target` before `reset` closes an existing Chat. */
  preflightTarget?: (bot: Bot, target?: BotSessionTarget) => Promise<unknown>
  /** Resolves a selector (including `path:...`) to its persisted `workspaceId` for target comparison. */
  resolveWorkspaceId?: (selector: string) => Promise<string | undefined>
  /** Shows the Chat's tab again if it was closed. */
  showTab: (bot: Bot, sessionId: string) => Promise<void>
  /** Stops the Chat and removes its tab; its history stays. A close that cannot be proven keeps the tab. */
  closeChat: (
    sessionId: string
  ) => Promise<Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>>
  /** Ends the mail a replaced Chat never read; its senders hear the bot started a new Chat. */
  dropUnreadMail: (bot: Bot, replacedSessionId: string | null) => Promise<void>
}

/** Who a bot chat's message is from: absent, a person; else another agent, or one of Orca's own turns. */
export type BotChatSender =
  | AgentMessageSource
  | 'bot-created'
  | 'card-answer'
  | { kind: 'took-over'; tookOver: TookOverNotice }

type Delivered = { sessionId: string; outcome: StructuredSessionTurnOutcome; fingerprint: string }

// One Chat change per bot at a time, so two first messages cannot each create a Chat.
const queues = new Map<string, Promise<void>>()

export function botChatSessions(deps: BotChatDependencies) {
  const requireBot = (botId: string): Bot => {
    const bot = deps.bots.list().find((entry) => entry.id === botId)
    if (!bot) {
      throw new Error('bot_not_found')
    }
    return bot
  }

  /** Retired first after target admission succeeds, so a failure leaves the bot pointing at its old Chat. */
  const replace = async (
    host: BotChatHost,
    bot: Bot,
    target?: BotSessionTarget
  ): Promise<string> => {
    validateBotSessionTarget(bot, target, { allBots: deps.bots.list() })
    await deps.preflightTarget?.(bot, target)
    if (bot.chatSessionId && host.deps.store.getConversation(bot.chatSessionId)) {
      const closed = await deps.closeChat(bot.chatSessionId)
      if (!closed.stopped) {
        throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
      }
    }
    const sessionId = randomUUID()
    await deps.createChat(bot, sessionId, target)
    // Saved before anything else can fail, so the bot never loses a Chat it made.
    await deps.bots.setChatSession(bot.id, sessionId)
    await carryQueuedMessages(host, bot.chatSessionId, sessionId)
    await deps.dropUnreadMail(bot, bot.chatSessionId)
    await nameNewHome(host, { ...bot, chatSessionId: sessionId }, bot.chatSessionId)
    return sessionId
  }

  /** The current Chat, or a new one when it is gone or runs another agent than the bot's. */
  const open = async (host: BotChatHost, bot: Bot, target?: BotSessionTarget): Promise<string> => {
    const allBots = deps.bots.list()
    const hasExplicitTarget =
      target !== undefined &&
      (target.worktree !== undefined || target.workingDirectory !== undefined)
    let resolvedWorkspaceId: string | undefined
    if (hasExplicitTarget) {
      const prelim = validateBotSessionTarget(bot, target, { allBots })
      resolvedWorkspaceId = await deps.resolveWorkspaceId?.(prelim.worktree)
      validateBotSessionTarget(bot, target, {
        allBots,
        ...(resolvedWorkspaceId ? { resolvedWorkspaceId } : {})
      })
    }
    const record = bot.chatSessionId ? host.deps.store.getConversation(bot.chatSessionId) : null
    if (
      record &&
      hasExplicitTarget &&
      !matchesBotSessionTarget(record, bot, target, {
        allBots,
        ...(resolvedWorkspaceId ? { resolvedWorkspaceId } : {})
      })
    ) {
      throw new Error('bot_chat_target_conflict')
    }
    return record?.provider === bot.agent && (!record.botId || record.botId === bot.id)
      ? record.sessionId
      : replace(host, bot, target)
  }

  const underLock = <T>(botId: string, work: (host: BotChatHost, bot: Bot) => Promise<T> | T) =>
    runKeyedSerializedOperation(queues, botId, async () =>
      work(await deps.host(), requireBot(botId))
    )

  const shown = async (host: BotChatHost, bot: Bot, sessionId: string): Promise<string> => {
    // Already visible on this host: skip republishing its tab (avoids loading the full host tab index).
    if (host.deps.store.isSessionTabVisible?.(sessionId) === true) {
      return sessionId
    }
    await deps.showTab(bot, sessionId)
    return sessionId
  }

  /** The bot's Chat session id, created on first use, with its tab shown. */
  const ensure = (botId: string, target?: BotSessionTarget): Promise<string> =>
    underLock(botId, async (host, bot) => shown(host, bot, await open(host, bot, target)))

  /** Runs `work` on the Chat as `ensure` gives it (a closed tab would refuse mail), holding the bot's
   *  lock through it, so a reset cannot retire the Chat between choosing it and mailing it. */
  const withChat = <T>(
    botId: string,
    work: (sessionId: string) => Promise<T> | T,
    target?: BotSessionTarget
  ): Promise<T> =>
    underLock(botId, async (host, bot) =>
      work(await shown(host, bot, await open(host, bot, target)))
    )

  /** Starts a new Chat; the old conversation stops and leaves the tab bar but stays in history. */
  const reset = (botId: string, target?: BotSessionTarget): Promise<string> =>
    underLock(botId, async (host, bot) => shown(host, bot, await replace(host, bot, target)))

  const deliver = async (
    host: BotChatHost,
    turnHost: StructuredAgentTurnHost,
    botId: string,
    sessionId: string,
    text: string,
    from?: BotChatSender,
    run?: BotRunFields
  ): Promise<Delivered> => {
    const sender =
      from === 'bot-created' || from === 'card-answer'
        ? { origin: from }
        : from?.kind === 'took-over'
          ? { origin: 'took-over' as const, tookOver: from.tookOver }
          : from
            ? { from }
            : {}
    const body = { ...botMessageBody(text, run), ...sender }
    const operationId = run?.messageId ?? mintAgentSessionOperationId(Date.now())
    assertBotRunWanted(run)
    const outcome = await sendAgentTurn({
      kind: 'structured-session',
      host: turnHost,
      sessionId,
      callerKey: `bot-chat:${botId}`,
      turn: {
        body,
        ...(from ? {} : { personsMessage: true }),
        operationId,
        expectedRuntimeFence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
        delivery: 'queue',
        // Asked again once a mutation queued ahead of it lets the send run.
        ...(run?.beforeDelivery ? { beforeRun: () => assertBotRunWanted(run) } : {}),
        ...botRunAdmission(run, () => assertBotRunWanted(run), sessionId, operationId, body)
      }
    })
    return { sessionId, outcome, fingerprint: agentSessionSendBodyFingerprint(sessionId, body) }
  }

  /** Holds the bot's lock through admission only: the agent's start and the dispatch settle after it,
   *  so opening the Chat, or the next send, never waits on a starting agent. */
  const deliverUnderLock = (
    botId: string,
    work: (host: BotChatHost, bot: Bot, admitting: StructuredAgentTurnHost) => Promise<Delivered>
  ): Promise<Delivered> => {
    let delivered: Promise<Delivered> | undefined
    return underLock(botId, async (host, bot) => {
      let admitted = (): void => {}
      const admission = new Promise<void>((resolve) => (admitted = resolve))
      const admitting: StructuredAgentTurnHost = {
        send: (...args) => host.send(...args).finally(admitted),
        waitForSendSettlement: (...args) => host.waitForSendSettlement(...args)
      }
      delivered = work(host, bot, admitting)
      await Promise.race([admission, delivered])
    }).then(() => delivered!)
  }

  const send = (
    botId: string,
    text: string,
    from?: BotChatSender,
    run?: BotRunFields
  ): Promise<Delivered> =>
    deliverUnderLock(botId, async (host, bot, admitting) =>
      deliver(host, admitting, botId, await open(host, bot), text, from, run)
    )

  /** As `sendToChat`, into another of the bot's chats the caller already checked takes mail. */
  const sendToSession = (
    botId: string,
    sessionId: string,
    text: string,
    run?: BotRunFields,
    from?: BotChatSender
  ): Promise<Delivered> =>
    deliverUnderLock(botId, async (host, _bot, admitting) =>
      deliver(host, admitting, botId, sessionId, text, from, run)
    )

  /** An owner's card answer into `sessionId`, or into the Chat; `sending` runs as the host's send starts. */
  const sendCardAnswer = (
    botId: string,
    sessionId: string | undefined,
    text: string,
    sending: () => void
  ): Promise<Delivered> =>
    deliverUnderLock(botId, async (host, bot, admitting) => {
      const send: StructuredAgentTurnHost['send'] = (...args) => {
        sending()
        return admitting.send(...args)
      }
      const chat = sessionId ?? (await open(host, bot))
      return deliver(host, { ...admitting, send }, botId, chat, text, 'card-answer')
    })

  return { ensure, reset, withChat, sendToChat: send, sendToSession, sendCardAnswer }
}

export function runtimeBotChats(runtime: OrcaRuntimeService) {
  return botChatSessions({
    bots: runtime.bots,
    host: () => requireStructuredHost(runtime),
    preflightTarget: (bot, target) => preflightBotSessionTarget(runtime, bot, target),
    resolveWorkspaceId: async (selector) =>
      (await runtime.resolveRuntimeFileTarget(selector)).worktree.id,
    createChat: async (bot, sessionId, target) => {
      await startBotSession(runtime, bot, {
        ...target,
        sessionId,
        actsFor: { actsFor: [...OWNER_ACTS_FOR] }
      })
    },
    showTab: (bot, sessionId) => showBotSessionTab(runtime, bot, sessionId),
    closeChat: (sessionId) => closeReplacedBotChat(runtime, sessionId),
    dropUnreadMail: (bot, replaced) => dropReplacedChatMail(runtime, bot.id, replaced)
  })
}
