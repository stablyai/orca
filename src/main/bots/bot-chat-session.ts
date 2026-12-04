// A bot's sessions are native chats in its home folder; its Chat is the one ongoing one, shared by the owner in Orca and by its direct messages.
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { randomUUID } from 'node:crypto'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import type { Bot, BotAgent } from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { nameNewHome, type BotHomeHost } from './bot-home-chat-name'
export { BOT_CREATED_KICKOFF } from '../../shared/bot-created-kickoff'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost } from './bot-structured-host'
export { requireStructuredHost } from './bot-structured-host'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost,
  type StructuredSessionTurnOutcome
} from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOutcome
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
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
import { botStartOptions } from './bot-start-options'
import { startBotSession } from './bot-session-start'
export { botWorkspaceSelector, startBotSession } from './bot-session-start'
import { showBotSessionTab } from './bot-session-tab-show'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { clearedInto } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

export type BotChatHost = StructuredAgentTurnHost &
  BotHomeHost &
  QueuedCarryHost & {
    deps: {
      store: {
        isSessionTabVisible?: (sessionId: string) => boolean
        admittedSendCount?: (sessionId: string) => number
        replaceSessionOptions?: StructuredAgentSessionHost['deps']['store']['replaceSessionOptions']
      }
    }
    reads?: Pick<StructuredAgentSessionHost['reads'], 'publishStatus'>
  }

export type BotChatDependencies = {
  bots: Pick<BotController, 'list' | 'setChatSession'>
  /** Installs the native-chat host on first use. */
  host: () => Promise<BotChatHost>
  /** Creates `sessionId` at rest, with its tab, in the bot's home; its first message starts it. */
  createChat: (bot: Bot, sessionId: string) => Promise<void>
  /** Shows the Chat's tab again if it was closed. */
  showTab: (bot: Bot, sessionId: string) => Promise<void>
  /** Stops the Chat and removes its tab; its history stays. A close that cannot be proven keeps the tab. */
  closeChat: (
    sessionId: string
  ) => Promise<Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>>
  /** Ends the mail a replaced Chat never read; its senders hear the bot started a new Chat. */
  dropUnreadMail: (bot: Bot, replacedSessionId: string | null) => Promise<void>
  resolveEmptyChatOptions?: (
    bot: Bot,
    existing: Readonly<Record<string, string>> | undefined
  ) => Record<string, string>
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

  /** Retired first, so a failure leaves the bot pointing at its old Chat for the retry. */
  const replace = async (host: BotChatHost, bot: Bot): Promise<string> => {
    if (bot.chatSessionId && host.deps.store.getConversation(bot.chatSessionId)) {
      const closed = await deps.closeChat(bot.chatSessionId)
      if (!closed.stopped) {
        throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
      }
    }
    const sessionId = randomUUID()
    await deps.createChat(bot, sessionId)
    // Saved before anything else can fail, so the bot never loses a Chat it made.
    await deps.bots.setChatSession(bot.id, sessionId)
    await carryQueuedMessages(host, bot.chatSessionId, sessionId)
    await deps.dropUnreadMail(bot, bot.chatSessionId)
    await nameNewHome(host, { ...bot, chatSessionId: sessionId }, bot.chatSessionId)
    return sessionId
  }

  /** The current Chat, or a new one when it is gone or runs another agent than the bot's. */
  const open = (host: BotChatHost, bot: Bot): Promise<string> | string => {
    const record = bot.chatSessionId ? host.deps.store.getConversation(bot.chatSessionId) : null
    return record?.provider === bot.agent ? record.sessionId : replace(host, bot)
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
  const ensure = (botId: string): Promise<string> =>
    underLock(botId, async (host, bot) => shown(host, bot, await open(host, bot)))

  /** Runs `work` on the Chat as `ensure` gives it (a closed tab would refuse mail), holding the bot's
   *  lock through it, so a reset cannot retire the Chat between choosing it and mailing it. */
  const withChat = <T>(botId: string, work: (sessionId: string) => Promise<T> | T): Promise<T> =>
    underLock(botId, async (host, bot) => work(await shown(host, bot, await open(host, bot))))

  /** Starts a new Chat; the old conversation stops and leaves the tab bar but stays in history. */
  const reset = (botId: string): Promise<string> =>
    underLock(botId, async (host, bot) => shown(host, bot, await replace(host, bot)))

  const syncEmptyLaunch = (botId: string): Promise<boolean> =>
    runKeyedSerializedOperation(queues, botId, async () => {
      const bot = deps.bots.list().find((entry) => entry.id === botId)
      const { resolveEmptyChatOptions } = deps
      if (!bot?.chatSessionId || !resolveEmptyChatOptions) {
        return false
      }
      const { chatSessionId } = bot
      const host = await deps.host()
      const { store } = host.deps
      const { replaceSessionOptions } = store
      if (!replaceSessionOptions) {
        return false
      }
      const readBlankRecord = () => {
        const record = store.getConversation(chatSessionId)
        return record &&
          record.provider === bot.agent &&
          record.neverStarted === true &&
          !record.lastTurn &&
          !record.forkedFrom &&
          clearedInto(record) === null &&
          (store.admittedSendCount?.(record.sessionId) ?? 0) === 0
          ? record
          : null
      }
      if (!readBlankRecord()) {
        return false
      }
      // Loading a saved conversation acquires the session lane itself.
      const { journal } = await host.conversation(chatSessionId)
      return host.serialize(chatSessionId, async () => {
        const record = readBlankRecord()
        if (
          !record ||
          journal.isClosed ||
          (await journal.reads.hasItems()) ||
          (await journal.reads.sendFingerprints()).length > 0 ||
          (await journal.queuedMessages.list()).length > 0
        ) {
          return false
        }
        const wanted = resolveEmptyChatOptions(bot, record.options)
        const resting = host.deps.agents.definition(bot.agent)?.restingOptions
        const entries = Object.entries(wanted).filter(([key]) => resting?.acceptsKey(key) ?? true)
        const current = record.options ?? {}
        if (
          entries.length === Object.keys(current).length &&
          entries.every(([key, value]) => Object.hasOwn(current, key) && current[key] === value)
        ) {
          return false
        }
        await replaceSessionOptions({
          sessionId: record.sessionId,
          fence: record.currentFence,
          options: Object.fromEntries(entries),
          now: Date.now()
        })
        host.reads?.publishStatus(record.sessionId)
        return true
      })
    })

  const deliver = async (
    host: BotChatHost,
    /** Sends the turn; the lock is released once it is admitted. */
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

  /** Held through admission, so a reset cannot retire the Chat between choosing and sending. Queues
   *  behind a running turn. `from` is absent for a person; `bot-created` is Orca's own first turn;
   *  `card-answer` is an owner's click on a card, which the chat draws as nothing; `took-over` is
   *  Orca's turn handing the bot a workspace.
   *  Returns the Chat it went to, and the fingerprint of the body it sent, which a queued card keeps
   *  until it is edited. */
  const sendToChat = (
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

  return { ensure, reset, withChat, syncEmptyLaunch, sendToChat, sendToSession, sendCardAnswer }
}

/** Stops a bot's conversation and removes its tab; its history stays. */
export function closeBotSession(
  runtime: OrcaRuntimeService,
  sessionId: string
): ReturnType<typeof closeStructuredAgentSessionChild> {
  return closeStructuredAgentSessionChild(sessionId, { runtime })
}

/** The bot as a chat on `agent` runs it: another agent starts on its own defaults, since the bot's
 *  launch belongs to its agent. */
export function botOnAgent(bot: Bot, agent: BotAgent | undefined): Bot {
  return agent && agent !== bot.agent ? botOnSetup(bot, { agent }) : bot
}

export function runtimeBotChats(runtime: OrcaRuntimeService) {
  return botChatSessions({
    bots: runtime.bots,
    host: () => requireStructuredHost(runtime),
    createChat: async (bot, sessionId) => {
      await startBotSession(runtime, bot, { sessionId, actsFor: { actsFor: [...OWNER_ACTS_FOR] } })
    },
    showTab: (bot, sessionId) => showBotSessionTab(runtime, bot, sessionId),
    closeChat: (sessionId) => closeReplacedBotChat(runtime, sessionId),
    dropUnreadMail: (bot, replaced) => dropReplacedChatMail(runtime, bot.id, replaced),
    resolveEmptyChatOptions: (bot, existing) => {
      const saved = botStartOptions(() => runtime.requireStore().getSettings(), bot, false)
      const launch = supportedStructuredSeedOptions(bot.agent, saved)
      const { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: _permissionMode, ...chatDefaults } =
        runtime.structuredAgentSessionLaunchSeedOptions(bot.agent) ?? {}
      const base = launch.model ? launch : { ...chatDefaults, ...launch }
      const carried = Object.entries(existing ?? {}).filter(
        ([key]) => key === 'interactionMode' || key === 'personality'
      )
      return { ...Object.fromEntries(carried), ...base }
    }
  })
}
