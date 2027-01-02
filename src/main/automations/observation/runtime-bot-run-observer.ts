// Reattaches a retained bot automation run after restart so it watches its turn and delivers its result.
import type { Automation, AutomationBotResultsTo } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import type { Bot } from '#shared/bot-types'
import { botAutomationSetup, botOnSetup } from '#shared/bots/settings/bot-agent-setup'
import { LINEAR_ISSUE_KEY_PATTERN } from '#shared/connector-bot-linear-contract'
import { runtimeBotAutomationSessions } from '../../bots/runs/bot-automation-sessions'
import { runtimeBotRunResults } from '../../bots/runs/bot-run-results'
import type { BotRunSend } from '../../bots/runs/bot-run-turn-watch'
import {
  findConversationChat,
  type ExternalConversationLinkStore
} from '../../external-conversations/external-conversation-links'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { watchAndDeliverBotRun } from '../bot-run-watch-delivery'
import { eventHasNoThread, missedItsThread } from '../launch/automation-launch'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { resolveAutomationChatRunMessageId } from './runtime-chat-run-observer'

export type ReattachedBotRunDeliveryTarget = {
  runsIn: 'new' | 'chat'
  resultsTo: AutomationBotResultsTo
  threadPost?: ConversationKey
  ownsConversation: boolean
}

/** Rebuilds delivery target and thread-post route from the persisted automation, run and thread links. */
export function resolveReattachedBotRunDeliveryTarget(
  automation: Pick<Automation, 'bot'>,
  run: Pick<AutomationRun, 'trigger' | 'event'>,
  bot: Pick<Bot, 'id'>,
  sessionId: string,
  linkStore?: ExternalConversationLinkStore
): ReattachedBotRunDeliveryTarget {
  const runsIn = automation.bot?.runsIn ?? 'new'
  const saved = automation.bot?.resultsTo ?? 'chat'
  if (saved !== 'thread') {
    return { runsIn, resultsTo: saved, ownsConversation: runsIn === 'new' }
  }
  const { event } = run
  if (run.trigger !== 'event') {
    return { runsIn, resultsTo: 'none', ownsConversation: runsIn === 'new' }
  }
  if (eventHasNoThread(event)) {
    return { runsIn, resultsTo: 'chat', ownsConversation: runsIn === 'new' }
  }
  if (runsIn === 'chat' && event?.conversation) {
    return {
      runsIn,
      resultsTo: 'thread',
      threadPost: event.conversation,
      ownsConversation: false
    }
  }
  if (
    runsIn === 'new' &&
    event?.conversation &&
    event.threadOwner &&
    linkStore &&
    findConversationChat(linkStore, event.threadOwner.conversation)?.sessionId === sessionId
  ) {
    return {
      runsIn,
      resultsTo: 'thread',
      threadPost: event.threadOwner.conversation,
      ownsConversation: false
    }
  }
  if (event?.source === 'linear' && event.subject && LINEAR_ISSUE_KEY_PATTERN.test(event.subject)) {
    return {
      runsIn,
      resultsTo: { linearIssue: event.subject },
      ownsConversation: runsIn === 'new'
    }
  }
  const linked =
    event?.conversation &&
    linkStore &&
    findConversationChat(linkStore, event.conversation, bot.id)?.sessionId === sessionId
  return {
    runsIn,
    resultsTo: linked ? 'thread' : 'none',
    ownsConversation: runsIn === 'new'
  }
}

/** Rebuilds the send fingerprint from the run's journal submission or queued card; null when absent. */
export async function rebuildBotRunSend(
  host: Pick<StructuredAgentSessionHost, 'conversation'>,
  sessionId: string,
  messageId: string,
  signal: AbortSignal
): Promise<BotRunSend | null> {
  signal.throwIfAborted()
  const opened = await host.conversation(sessionId)
  signal.throwIfAborted()
  const [submission, card, linked] = await Promise.all([
    opened.journal.reads.submission(messageId),
    opened.journal.queuedMessages.get(messageId),
    opened.journal.reads.input({ kind: 'linked-to', messageId })
  ])
  signal.throwIfAborted()
  const fingerprint =
    submission?.payloadFingerprint ??
    linked.submissions.at(-1)?.payloadFingerprint ??
    card?.fingerprint ??
    null
  return fingerprint === null ? null : { sessionId, clientMessageId: messageId, fingerprint }
}

/** A finished run whose bot is gone has nobody to post its result: that stays in its conversation and
 *  history, and the run says why. */
export async function failWithoutBot(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  automation: Pick<Automation, 'bot'>,
  observation: AutomationRunCompletionObservation,
  signal: AbortSignal
): Promise<AutomationRunCompletionObservation> {
  const bot = automation.bot
  if (
    !bot ||
    observation.status !== 'completed' ||
    runtime.parts.bots.records.list().some((entry) => entry.id === bot.botId)
  ) {
    return observation
  }
  const { runsIn, resultsTo } = resolveReattachedBotRunDeliveryTarget(
    automation,
    run,
    { id: bot.botId },
    run.chatSessionId ?? ''
  )
  const staysInChat = resultsTo === 'none' || (resultsTo === 'chat' && runsIn === 'chat')
  // An answer that can't be read counts as one to post, and the output collected so far stays.
  const unread = (error: unknown): null => {
    if (signal.aborted) {
      throw error
    }
    console.warn('[automations] could not read the answer of a run without its bot:', error)
    return null
  }
  if (
    (staysInChat && !missedItsThread(automation, run, resultsTo)) ||
    isQuietBotResult((await readBotRunAnswer(runtime, run, signal).catch(unread)) ?? '')
  ) {
    return observation
  }
  return { ...observation, status: 'dispatch_failed', ...automationRunFailure('botMissing') }
}

/** What a bot run's finished turn would have delivered; the run's snapshot joins all it said on the way. */
async function readBotRunAnswer(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  signal: AbortSignal
): Promise<string | null> {
  const host = getStructuredAgentSessionHost()
  const messageId = resolveAutomationChatRunMessageId(undefined, run, true)
  if (!host || !run.chatSessionId || !messageId) {
    return null
  }
  const send = await rebuildBotRunSend(host, run.chatSessionId, messageId, signal)
  if (!send) {
    return null
  }
  const turns = await runtimeBotRunResults(runtime).watch()
  const stop = (): void => turns.dispose()
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    const end = await turns.next(send)
    return 'message' in end ? end.message.trim() : null
  } finally {
    signal.removeEventListener('abort', stop)
    turns.dispose()
  }
}

/** Observes a reattached bot run through the same turn watch and delivery path as launch. */
export async function observeBotAutomationRun(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  automation: Automation,
  signal: AbortSignal
): Promise<AutomationRunCompletionObservation | null> {
  const botTarget = automation.bot
  const sessionId = run.chatSessionId
  if (!botTarget || !sessionId) {
    return null
  }
  const rawBot = runtime.parts.bots.records.list().find((entry) => entry.id === botTarget.botId)
  if (!rawBot) {
    return null
  }
  const setup = botAutomationSetup(botTarget, rawBot)
  const bot = setup.own ? botOnSetup(rawBot, setup) : rawBot
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('Chat session unavailable')
  }
  const messageId = resolveAutomationChatRunMessageId(undefined, run, true)
  if (!messageId) {
    return null
  }
  const send = await rebuildBotRunSend(host, sessionId, messageId, signal)
  if (!send) {
    return null
  }
  const linkStore = runtime.parts.host.requireStore()
  const deliveryTarget = resolveReattachedBotRunDeliveryTarget(
    automation,
    run,
    bot,
    sessionId,
    linkStore
  )
  const results = runtimeBotRunResults(runtime)
  const turns = await results.watch()
  const sessions = runtimeBotAutomationSessions(runtime)
  return watchAndDeliverBotRun({
    turns,
    send,
    results,
    sessions,
    automation,
    run,
    bot,
    ...deliveryTarget,
    signal
  })
}
