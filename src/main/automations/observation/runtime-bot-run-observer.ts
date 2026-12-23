// Reattaches a retained bot automation run after restart so it watches its turn and delivers its result.
import {
  isNewBotAutomationConversation,
  type Automation,
  type AutomationBotResultsTo,
  type AutomationBotRunsIn
} from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import { botAutomationSetup, botOnSetup } from '../../../shared/bots/bot-agent-setup'
import { LINEAR_ISSUE_KEY_PATTERN } from '../../../shared/connector-bot-linear-contract'
import { runtimeBotAutomationSessions } from '../../bots/bot-automation-sessions'
import { runtimeBotRunResults } from '../../bots/bot-run-results'
import type { BotRunSend } from '../../bots/bot-run-turn-watch'
import {
  findConversationChat,
  type ExternalConversationLinkStore
} from '../../external-conversations/external-conversation-links'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { watchAndDeliverBotRun } from '../bot-run-watch-delivery'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { resolveAutomationChatRunMessageId } from './runtime-chat-run-observer'

export type ReattachedBotRunDeliveryTarget = {
  runsIn: AutomationBotRunsIn
  resultsTo: AutomationBotResultsTo
  threadPost?: ConversationKey
  ownsConversation: boolean
}

/** Rebuilds delivery target and thread-post route from the persisted automation, run and thread links. */
export function resolveReattachedBotRunDeliveryTarget(
  automation: Pick<Automation, 'bot'>,
  run: Pick<AutomationRun, 'trigger' | 'event' | 'ownsRunChat'>,
  bot: Pick<Bot, 'id'>,
  sessionId: string,
  linkStore?: ExternalConversationLinkStore
): ReattachedBotRunDeliveryTarget {
  const runsIn = automation.bot?.runsIn ?? 'new'
  const newMode = isNewBotAutomationConversation(runsIn)
  const ownsConversation = run.ownsRunChat !== undefined ? run.ownsRunChat : newMode
  const saved = automation.bot?.resultsTo ?? 'chat'
  if (saved !== 'thread') {
    return { runsIn, resultsTo: saved, ownsConversation }
  }
  const { event } = run
  if (run.trigger !== 'event') {
    return { runsIn, resultsTo: 'none', ownsConversation }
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
    newMode &&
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
      ownsConversation
    }
  }
  const linked =
    event?.conversation &&
    linkStore &&
    findConversationChat(linkStore, event.conversation, bot.id)?.sessionId === sessionId
  return {
    runsIn,
    resultsTo: linked ? 'thread' : 'none',
    ownsConversation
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
  const rawBot = runtime.bots?.list().find((entry) => entry.id === botTarget.botId)
  if (!rawBot) {
    return null
  }
  const setup = botAutomationSetup(botTarget, rawBot)
  const bot = setup.own ? botOnSetup(rawBot, setup) : rawBot
  await runtime.ensureStructuredAgentSessionHost()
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
  const linkStore = typeof runtime.requireStore === 'function' ? runtime.requireStore() : undefined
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
  const skippedLaunchDelivery =
    run.launchHadDelivery === true &&
    (deliveryTarget.resultsTo === 'none' ||
      (deliveryTarget.resultsTo === 'chat' && deliveryTarget.runsIn === 'chat'))
  return watchAndDeliverBotRun({
    turns,
    send,
    results,
    sessions,
    automation,
    run,
    bot,
    ...deliveryTarget,
    deleteChatAfterRun: run.deleteChatAfterRun === true && !skippedLaunchDelivery,
    signal
  })
}
