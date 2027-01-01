// Where an agent's automation run's prompt goes: a new conversation in the agent's home, a Home Chat, or a chat it names.
import { randomUUID } from 'node:crypto'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import {
  enforceExistingChatAutomationPermission,
  type BotAutomationPermissionContext
} from './bot-automation-chat-permission'
import type { Bot } from '#shared/bot-types'
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  dispatchRejectedByTransientStartFailure,
  wireRefusalIsTransientStartFailure
} from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { AutomationRetryableStartError } from '../../automations/launch/automation-launch'
import type {
  BotAutomationSessions,
  BotRunReconcile
} from '../../automations/bot-automation-launch'
import type { BotRunSend } from './bot-run-turn-watch'
import type { InProcessCreateOptions } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-create-options'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { StructuredSessionTurnOutcome } from '../../runtime/orchestration/turn-delivery/send-agent-turn'
import { runtimeBotChats, startBotSession, type botChatSessions } from '../chats/bot-chat-session'
import { botMessageBody, type BotRunFields } from './bot-run-message-body'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { chatIsIdle, stopChat } from '../../external-conversations/external-conversation-chat'
import { botChatTakingMail } from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { botChatGone } from '../../runtime/integrations/automations/runtime-automation-target'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomes } from '#shared/bots/chats/bot-home-of'
import { sendBotGroupAutomationRun } from '../groups/bot-group-automation-run'
import { runtimeBotGroups } from '../groups/bot-group-runtime'
import { automationHome } from '../access/bot-conversation-acts-for'
import { closeSupersededLooks } from '../look-around/bot-superseded-look-close'
import { isBotSessionThreadLinked } from '../chats/bot-chat-replacement'
import { teammateOf } from '../turns/bot-turn-audience'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'

const MAX_TRACKED_AUTOMATIONS = 512
const MAX_TRACKED_FAILED_RUNS_PER_AUTOMATION = 32
const limitedBackgroundRunsByRuntime = new WeakMap<
  OrcaRuntimeService,
  Map<string, Map<string, number>>
>()

function getTrackedLimitedRuns(runtime: OrcaRuntimeService): Map<string, Map<string, number>> {
  let byAutomation = limitedBackgroundRunsByRuntime.get(runtime)
  if (!byAutomation) {
    byAutomation = new Map()
    limitedBackgroundRunsByRuntime.set(runtime, byAutomation)
  }
  return byAutomation
}

type BotAutomationSessionDependencies = {
  chats: Pick<ReturnType<typeof botChatSessions>, 'sendToChat' | 'sendToSession'>
  /** The session running one of the bot's chats that takes mail; null when it is gone. */
  chatTakingMail: (bot: Bot, chatId: string) => Promise<{ sessionId: string } | null>
  /** A new conversation in the bot's home, named `title` and started by the message. */
  startSession: (
    bot: Bot,
    title: string,
    message: { text: string; clientMessageId: string; run?: BotRunFields },
    actsFor: BotConversationActsFor,
    sessionId: string,
    gates: Pick<InProcessCreateOptions, 'beforeFirstMessage' | 'beforeDelivery'>,
    permission?: BotAutomationPermissionContext
  ) => Promise<unknown>
  homeOf: BotAutomationSessions['homeOf']
  /** A run in a group room the bot is a member of, by its member session there. */
  sendToGroupRoom: (
    bot: Bot,
    sessionId: string,
    text: string,
    run?: BotRunFields
  ) => Promise<BotRunSend>
  /** Ensures an existing chat meets the external-input safety default before delivery. */
  ensureSafeChatPermission?: (
    bot: Bot,
    sessionId: string,
    permission?: BotAutomationPermissionContext
  ) => Promise<void>
}

/** The Chat and message a send went to; throws when the Chat refused or rejected it. */
export function chatThatTookIt(sent: {
  sessionId: string
  outcome: StructuredSessionTurnOutcome
  fingerprint: string
}): BotRunSend {
  const { outcome } = sent
  if (outcome.kind === 'refused') {
    if (wireRefusalIsTransientStartFailure(outcome.refusal)) {
      throw new AutomationRetryableStartError(outcome.refusal.message)
    }
    throw new Error(outcome.refusal.message)
  }
  if (outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected') {
    const message = outcome.submission.reason ?? "The bot's Chat did not take the prompt."
    if (dispatchRejectedByTransientStartFailure(outcome.submission)) {
      throw new AutomationRetryableStartError(message)
    }
    throw new Error(message)
  }
  return {
    sessionId: sent.sessionId,
    clientMessageId: outcome.clientMessageId,
    fingerprint: sent.fingerprint
  }
}

/** A run's result send to its Chat. Its id is the run's own, so a replay refused for a changed
 *  payload (the automation was renamed since) was delivered when the Chat took that earlier send. */
export async function chatTookRunResult(
  sending: Promise<Parameters<typeof chatThatTookIt>[0]>,
  messageId: string,
  earlierTaken: (sessionId: string, messageId: string) => Promise<boolean> = chatTookEarlierSend
): Promise<void> {
  const sent = await sending
  const { outcome } = sent
  const reused =
    outcome.kind === 'refused' &&
    outcome.refusal.code === 'agent_session_operation_conflict' &&
    outcome.refusal.details?.reason === 'operationIdReused'
  if (!reused || !(await earlierTaken(sent.sessionId, messageId))) {
    chatThatTookIt(sent)
  }
}

/** Sent and not rejected, or still queued to send. */
async function chatTookEarlierSend(sessionId: string, messageId: string): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return false
  }
  const { journal } = await host.conversation(sessionId)
  const [submission, card] = await Promise.all([
    journal.reads.submission(messageId),
    journal.queuedMessages.get(messageId)
  ])
  return submission ? submission.dispatchState !== 'rejected' : card !== null
}

/** The Home Chat may be linked to another conversation: a wait's answer for its gone chat's thread
 *  must not post there. */
function withoutConversation(run: BotRunFields | undefined): BotRunFields | undefined {
  if (!run?.automationRun?.toConversation) {
    return run
  }
  const { toConversation: _dropped, ...automationRun } = run.automationRun
  return { ...run, automationRun }
}

export function botAutomationSessions(
  deps: BotAutomationSessionDependencies
): Omit<BotAutomationSessions, 'release'> {
  return {
    startConversation: async (
      bot,
      {
        text,
        title,
        sessionId = randomUUID(),
        run,
        actsFor,
        beforeFirstMessage,
        beforeDelivery,
        externalInput,
        explicitPermissionMode,
        explicitPermissionModeOwnerAuthorized
      }
    ) => {
      const clientMessageId = run?.messageId ?? randomUUID()
      const send: BotRunSend = {
        sessionId,
        clientMessageId,
        fingerprint: agentSessionSendBodyFingerprint(sessionId, botMessageBody(text))
      }
      // The chat registers right after a yes with nothing awaited, so its agent has the prompt then.
      const delivering = (): boolean => {
        const kept = beforeDelivery?.() ?? true
        if (kept) {
          run?.admitted?.(send)
        }
        return kept
      }
      await deps.startSession(
        bot,
        title,
        { text, clientMessageId, ...(run ? { run } : {}) },
        actsFor,
        sessionId,
        { beforeFirstMessage, beforeDelivery: delivering },
        { externalInput, explicitPermissionMode, explicitPermissionModeOwnerAuthorized }
      )
      return send
    },
    sendToBotChat: async (bot, chatId, text, run, homeIfGone, permission) => {
      if (isBotGroupMemberSession(chatId)) {
        await deps.ensureSafeChatPermission?.(bot, chatId, permission)
        return deps.sendToGroupRoom(bot, chatId, text, run)
      }
      const chat = await deps.chatTakingMail(bot, chatId)
      if (!chat && homeIfGone) {
        return chatThatTookIt(
          await deps.chats.sendToChat(
            bot.id,
            homeIfGone,
            text,
            undefined,
            withoutConversation(run),
            permission?.externalInput && deps.ensureSafeChatPermission
              ? (sessionId) => deps.ensureSafeChatPermission!(bot, sessionId, permission)
              : undefined
          )
        )
      }
      if (!chat) {
        throw new Error(botChatGone(bot.name, chatId))
      }
      await deps.ensureSafeChatPermission?.(bot, chat.sessionId, permission)
      return chatThatTookIt(await deps.chats.sendToSession(bot.id, chat.sessionId, text, run))
    },
    sendToSession: async (bot, sessionId, text, run, permission) => {
      await deps.ensureSafeChatPermission?.(bot, sessionId, permission)
      return chatThatTookIt(await deps.chats.sendToSession(bot.id, sessionId, text, run))
    },
    sendToChat: async (bot, home, text, run, permission) =>
      chatThatTookIt(
        await deps.chats.sendToChat(
          bot.id,
          home,
          text,
          undefined,
          run,
          permission?.externalInput && deps.ensureSafeChatPermission
            ? (sessionId) => deps.ensureSafeChatPermission!(bot, sessionId, permission)
            : undefined
        )
      ),
    homeOf: deps.homeOf
  }
}

/** `refuseDuringShutdown`: its new conversations cancel instead of installing the chat host once
 *  the app or server is shutting down (Tidy-up's). */
export function runtimeBotAutomationSessions(
  runtime: OrcaRuntimeService,
  options: { refuseDuringShutdown?: true } = {}
): BotAutomationSessions {
  const sessions = botAutomationSessions({
    chats: runtimeBotChats(runtime),
    chatTakingMail: (bot, chatId) => botChatTakingMail(runtime, bot, chatId),
    startSession: (bot, title, message, actsFor, sessionId, gates, permission) =>
      startBotSession(runtime, bot, {
        message,
        background: true,
        userConversationName: title,
        actsFor,
        ...gates,
        ...(permission?.externalInput !== undefined
          ? { externalInput: permission.externalInput }
          : {}),
        ...(permission?.explicitPermissionMode !== undefined
          ? { explicitPermissionMode: permission.explicitPermissionMode }
          : {}),
        ...(permission?.explicitPermissionModeOwnerAuthorized !== undefined
          ? {
              explicitPermissionModeOwnerAuthorized:
                permission.explicitPermissionModeOwnerAuthorized
            }
          : {}),
        sessionId,
        ...options
      }),
    sendToGroupRoom: (bot, sessionId, text, run) =>
      sendBotGroupAutomationRun(runtimeBotGroups(runtime), bot, sessionId, text, run),
    ensureSafeChatPermission: (bot, sessionId, permission) =>
      enforceExistingChatAutomationPermission(runtime, bot, sessionId, permission),
    homeOf: (bot, target) => {
      const refusal = automationPersonRefusal(runtime, bot, target)
      if (refusal) {
        throw new Error(refusal)
      }
      return automationHome(runtime, bot, target)
    }
  })
  return {
    ...sessions,
    release: async (sessionId, reconcile) => {
      const host = getStructuredAgentSessionHost()
      if (host && reconcile) {
        await reconcileLimitedBackgroundRuns(runtime, host, sessionId, reconcile).catch(
          (error: unknown) => console.warn('[bots] could not reconcile superseded runs', error)
        )
      }
      await host
        ?.releaseIdleSession(sessionId)
        .catch((error: unknown) => console.warn('[bots] could not release a finished run', error))
    }
  }
}

/** Why an automation can't run for its person now: the team that gave them the bot no longer does. One
 *  the owner resumed after removing their share runs. */
export function automationPersonRefusal(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'id' | 'shares'>,
  target: Pick<AutomationBotTarget, 'home' | 'isFor'> | undefined
): string | null {
  // A helper's names its person without their Home.
  const accountId = target?.home ?? (target?.isFor && teammateOf(target.isFor)?.accountId)
  const throughTeam = bot.shares?.some(
    (share) =>
      share.kind === 'account' && share.accountId === accountId && isTeamShareId(share.shareId)
  )
  if (!accountId || !throughTeam) {
    return null
  }
  const access = runtime.parts.bots.records.shareRoles.accessOf({ botId: bot.id, accountId })
  return access === 'none' || access === 'paused'
    ? 'The person this automation is for no longer has this bot.'
    : null
}

async function reconcileLimitedBackgroundRuns(
  runtime: OrcaRuntimeService,
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: string,
  { automationId, bot, scheduledFor, rerun, succeeded }: BotRunReconcile
): Promise<void> {
  if (!succeeded) {
    if (!host.deps.store.isSessionInBackground(sessionId)) {
      return
    }
    const cut = await host
      .journalReads(sessionId)
      .then((reads) => reads.usageLimitCut())
      .catch(() => null)
    if (!cut) {
      return
    }
    const byAutomation = getTrackedLimitedRuns(runtime)
    let tracked = byAutomation.get(automationId)
    if (!tracked) {
      if (byAutomation.size >= MAX_TRACKED_AUTOMATIONS) {
        const oldest = byAutomation.keys().next().value
        if (oldest !== undefined) {
          byAutomation.delete(oldest)
        }
      }
      tracked = new Map()
      byAutomation.set(automationId, tracked)
    }
    if (tracked.size >= MAX_TRACKED_FAILED_RUNS_PER_AUTOMATION && !tracked.has(sessionId)) {
      const oldestSession = tracked.keys().next().value
      if (oldestSession !== undefined) {
        tracked.delete(oldestSession)
      }
    }
    tracked.set(sessionId, scheduledFor)
    return
  }
  const byAutomation = limitedBackgroundRunsByRuntime.get(runtime)
  const tracked = byAutomation?.get(automationId)
  if (!tracked || tracked.size === 0) {
    return
  }
  const rootOf = botHomeRootOf(host)
  const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
  const eligible: string[] = []
  const stale: string[] = []
  for (const [failedId, failedAt] of tracked.entries()) {
    const superseded = rerun ? failedAt <= scheduledFor : failedAt < scheduledFor
    if (failedId === sessionId || !superseded) {
      continue
    }
    const root = rootOf(failedId)
    if (
      !host.deps.store.getConversation(failedId) ||
      !host.deps.store.isSessionInBackground(failedId) ||
      homeRoots.has(root) ||
      isBotGroupMemberSession(failedId) ||
      isBotGroupMemberSession(root) ||
      isBotSessionThreadLinked(runtime, failedId) ||
      (root !== failedId && isBotSessionThreadLinked(runtime, root))
    ) {
      stale.push(failedId)
      continue
    }
    eligible.push(failedId)
  }
  for (const failedId of stale) {
    tracked.delete(failedId)
  }
  if (eligible.length > 0) {
    await closeSupersededLooks(host, eligible)
    for (const failedId of eligible) {
      if (!host.deps.store.isSessionInBackground(failedId)) {
        tracked.delete(failedId)
      }
    }
  }
  if (tracked.size === 0 && byAutomation?.get(automationId) === tracked) {
    byAutomation.delete(automationId)
  }
}

/** A bot conversation's turn, stopped with the chat's own Stop; no installed host runs none. */
export const botTurns = {
  stop: (sessionId: string, signal?: AbortSignal) =>
    stopChat(getStructuredAgentSessionHost(), { sessionId }, signal),
  running: (sessionId: string): boolean => !chatIsIdle(getStructuredAgentSessionHost(), sessionId)
}
