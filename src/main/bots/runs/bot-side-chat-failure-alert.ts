// Tells a bot's Home Chat once when one of its side chats has a turn fail (or die with its
// provider) and Orca will not rerun it. Derived from the failure event and journal with no stored state.
import { createHash } from 'node:crypto'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { Bot } from '../../../shared/bot-types'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { botHomeOfSession, botHomeOpenable } from '../../../shared/bots/chats/bot-home-of'
import { inlineUntrusted } from '../../../shared/quoted-text-fence'
import { AgentSessionJournalError } from '../../native-chat/agent-session-journal/writing/journal-write-guards'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionObservedWork } from '../../native-chat/agent-session-wire/observations/structured-agent-session-observed-work'
import type { StructuredAgentSessionRequestFailure } from '../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { RuntimeAutomationCommands } from '../../runtime/integrations/automations/runtime-automation-commands'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  createCanonicalOrcaSessionResolver,
  createChatOrcaSessionIdResolver
} from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  readAgentSessionRecordStore
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { chatWorkerDispatches } from '../../runtime/orchestration/workers/turn-stops/chat-worker-error-escalation'
import {
  isSenderOwnRejection,
  type ChatRequestError
} from '../../runtime/orchestration/workers/turn-stops/chat-worker-error-words'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import { runtimeBotChats } from '../chats/bot-chat-session'
import { botHomeOfChat } from '../access/bot-conversation-acts-for'
import { botChatTakingMailNow } from '../../runtime/rpc/methods/bots/chats/chat-reach'

export type BotSideChatFailureContext = {
  error: ChatRequestError | null
  why: 'failed' | 'failed-continues'
  reason?: string
}

type ObservedWork = Pick<
  StructuredAgentSessionObservedWork,
  'working' | 'activeTurn' | 'publishedLatestTurn'
>

const inFlightAlerts = new Set<string>()

export function sideChatFailureAlertId(
  root: string,
  failure: Pick<StructuredAgentSessionRequestFailure, 'kind' | 'id'>
): string {
  return `msg_sidechatfail_${createHash('sha256')
    .update(JSON.stringify([root, failure.kind, failure.id]))
    .digest('hex')
    .slice(0, 24)}`
}

async function readCurrentWork(
  host: Pick<StructuredAgentSessionHost, 'currentWork'>,
  sessionId: string
): Promise<ObservedWork | null | 'closed'> {
  try {
    return await host.currentWork(sessionId)
  } catch (error) {
    if (error instanceof AgentSessionJournalError && error.code === 'journal_closed') {
      return 'closed'
    }
    throw error
  }
}

function isNewerPromptAfter(
  failure: Pick<StructuredAgentSessionRequestFailure, 'kind' | 'id'>,
  failureSeq: number,
  lastPrompt: AgentJournalRenderItem | null
): boolean {
  if (!lastPrompt || lastPrompt.itemId === failure.id || lastPrompt.sequence <= failureSeq) {
    return false
  }
  return (
    failure.kind !== 'turn' ||
    !(lastPrompt.turnScope?.kind === 'turn' && lastPrompt.turnScope.turnItemId === failure.id)
  )
}

function isAutomationMessage(item: AgentJournalRenderItem | null): boolean {
  return (
    item?.body.kind === 'message' &&
    (item.body.origin === 'automation-run' || item.body.automationRun !== undefined)
  )
}

type ShowsAutomations = {
  parts: { commands: { automations: Pick<RuntimeAutomationCommands, 'show'> } }
}

function isAutomationOwnChatPrompt(
  runtime: ShowsAutomations,
  firstPrompt: AgentJournalRenderItem | null,
  lastPrompt: AgentJournalRenderItem | null
): boolean {
  if (!isAutomationMessage(firstPrompt) || firstPrompt?.body.kind !== 'message') {
    return false
  }
  const run = firstPrompt.body.automationRun
  // Waits always target an existing chat (runsIn: 'chat'), never a run's own chat.
  if (run?.wait) {
    return false
  }
  if (!run?.automation.id) {
    return true
  }
  try {
    return runtime.parts.commands.automations.show(run.automation.id).bot?.runsIn !== 'chat'
  } catch {
    // Deleted automation: if a non-automation follow-up prompt ran later, do not silence it.
    return !(
      lastPrompt &&
      lastPrompt.itemId !== firstPrompt.itemId &&
      lastPrompt.body.kind === 'message' &&
      !isAutomationMessage(lastPrompt)
    )
  }
}

async function isEligibleLatestFailure(
  runtime: ShowsAutomations,
  host: Pick<StructuredAgentSessionHost, 'currentWork' | 'journalReads'>,
  failure: Pick<StructuredAgentSessionRequestFailure, 'sessionId' | 'kind' | 'id' | 'outcome'>
): Promise<boolean> {
  const work = await readCurrentWork(host, failure.sessionId)
  if (work === 'closed' || (work !== null && (work.working() || work.activeTurn() !== null))) {
    return false
  }
  try {
    const reads = await host.journalReads(failure.sessionId)
    const [failureItem, floor, lastPrompt, firstPrompt] = await Promise.all([
      reads.item(failure.id),
      reads.contextFloor(),
      reads.promptItem('last'),
      isBotGroupMemberSession(failure.sessionId) ? Promise.resolve(null) : reads.promptItem('first')
    ])
    // An automation run's own chat (runsIn: 'new') already reports via deliverBotRunResult.
    if (isAutomationOwnChatPrompt(runtime, firstPrompt, lastPrompt)) {
      return false
    }
    if (!failureItem || (floor !== null && failureItem.sequence <= floor.sequence)) {
      return false
    }
    if (isNewerPromptAfter(failure, failureItem.sequence, lastPrompt)) {
      return false
    }
    const latestTurn = work ? work.publishedLatestTurn(null) : null
    if (failure.kind === 'refused-send') {
      if (latestTurn) {
        const turnItem = await reads.item(latestTurn.itemId)
        return !(turnItem && turnItem.sequence > failureItem.sequence)
      }
      if (work !== null) {
        return true
      }
      const newest = await reads.newestTurn()
      if (!newest) {
        return true
      }
      const named = await reads.namedTurn(newest.turnId)
      const newestItem = named.scope ? await reads.item(named.scope.turnItemId) : null
      return !(newestItem && newestItem.sequence > failureItem.sequence)
    }
    const turn = readAgentJournalTurn(failureItem.body)
    if (!turn || (failure.outcome !== 'interruption' && turn.state === 'running')) {
      return false
    }
    if (work !== null) {
      if (!latestTurn) {
        return false
      }
      if (latestTurn.itemId === failure.id) {
        return true
      }
      const boundaryItem = await reads.item(latestTurn.itemId)
      return (
        boundaryItem !== null &&
        !isRootAgentJournalItem(boundaryItem) &&
        boundaryItem.turnScope?.kind === 'turn' &&
        boundaryItem.turnScope.turnItemId === failure.id
      )
    }
    const newest = await reads.newestTurn()
    return newest !== null && newest.turnId === turn.turnId
  } catch (error) {
    if (error instanceof AgentSessionJournalError && error.code === 'journal_closed') {
      return false
    }
    throw error
  }
}

/** Sends one Home Chat status mail for a bot side chat whose turn failed and will not auto-retry. */
export async function alertBotSideChatFailure(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'id'>,
  failure: StructuredAgentSessionRequestFailure,
  context: BotSideChatFailureContext
): Promise<void> {
  const { error, why, reason } = context
  if (
    why === 'failed-continues' ||
    !error ||
    isSenderOwnRejection(error) ||
    (failure.outcome === 'interruption' && !failure.death) ||
    !isOrcaSessionId(failure.sessionId)
  ) {
    return
  }
  const currentBot = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id)
  const store = readAgentSessionRecordStore()
  const rootOf = createChatOrcaSessionIdResolver(store)
  const root = createCanonicalOrcaSessionResolver(store)(failure.sessionId)
  const record = store?.getRecord(failure.sessionId) ?? null
  if (
    !currentBot ||
    botHomeOfSession(currentBot, failure.sessionId, rootOf) !== null ||
    (record && clearedInto(record) !== null) ||
    isBotBackgroundRun(runtime.parts.bots.lookAround, record ?? { sessionId: failure.sessionId }) ||
    (root !== failure.sessionId &&
      isBotBackgroundRun(runtime.parts.bots.lookAround, { sessionId: root }))
  ) {
    return
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const id = sideChatFailureAlertId(root, failure)
  const host = getStructuredAgentSessionHost()
  if (
    !host ||
    chatWorkerDispatches(failure.sessionId, db).length > 0 ||
    inFlightAlerts.has(id) ||
    db.inbox.getMessageById(id)
  ) {
    return
  }
  inFlightAlerts.add(id)
  try {
    if (!(await isEligibleLatestFailure(runtime, host, failure))) {
      return
    }
    const latestBot = runtime.parts.bots.records.list().find((entry) => entry.id === currentBot.id)
    if (!latestBot) {
      return
    }
    const sendInHome = async (
      target: ReturnType<typeof botHomeOfChat>,
      home: string
    ): Promise<string | null> => {
      if (
        (await host.readUsageLimitContinue(failure.sessionId))?.state === 'scheduled' ||
        !(await isEligibleLatestFailure(runtime, host, failure))
      ) {
        return null
      }
      const liveBot = runtime.parts.bots.records.list().find((entry) => entry.id === currentBot.id)
      if (!liveBot) {
        return null
      }
      if (!botHomeOpenable(liveBot, target)) {
        throw new Error('bot_not_shared')
      }
      const homeSessionId = botChatTakingMailNow(runtime, liveBot, home)?.sessionId ?? home
      if (
        !isOrcaSessionId(homeSessionId) ||
        rootOf(homeSessionId) === root ||
        db.inbox.getMessageById(id) ||
        chatWorkerDispatches(failure.sessionId, db).length > 0
      ) {
        return null
      }
      const from = formatOrcaSessionAddress(root)
      const rawTitle =
        record?.conversationName?.trim() || store?.getRecord(root)?.conversationName?.trim()
      const title = rawTitle ? inlineUntrusted(rawTitle, 120) : null
      const label = title ? `"${title}"` : 'an untitled side chat'
      const subject = title ? `Side chat failed: ${title}` : 'Side chat failed'
      const detail = reason?.trim() || 'The turn failed without a recorded reason.'
      const body = [
        `A turn in ${label} (${from}) failed and will not auto-retry.`,
        `Reason: ${detail}`,
        'Look at the chat or send a message to retry.'
      ].join('\n')
      const to = formatOrcaSessionAddress(homeSessionId)
      db.messages.insertMessage({
        id,
        from,
        to,
        type: 'status',
        subject,
        body,
        senderUnverified: false
      })
      return to
    }
    const chats = runtimeBotChats(runtime)
    // Hold the Home lock through freshness recheck and insert so a Home reset cannot retire it mid-flight.
    const runInHome = async (target: ReturnType<typeof botHomeOfChat>): Promise<string | null> => {
      try {
        return await chats.withChat(currentBot.id, target, (home) => sendInHome(target, home))
      } catch (error) {
        if (error instanceof Error && error.message === 'bot_not_found') {
          return null
        }
        if (target !== 'owner' && error instanceof Error && error.message === 'bot_not_shared') {
          return runInHome('owner')
        }
        throw error
      }
    }
    const notifiedTo = await runInHome(botHomeOfChat(runtime, latestBot, failure.sessionId))
    if (notifiedTo) {
      runtime.parts.mail.notifyMessageArrived(notifiedTo, 'status')
    }
  } finally {
    inFlightAlerts.delete(id)
  }
}
