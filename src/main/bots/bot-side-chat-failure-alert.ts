// Tells a bot's Home Chat once when one of its side chats has a turn fail (or die with its
// provider) and Orca will not rerun it. Derived from the failure event and journal with no stored state.
import { createHash } from 'node:crypto'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { Bot } from '../../shared/bot-types'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import { AgentSessionJournalError } from '../native-chat/agent-session-journal/writing/journal-write-guards'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionRequestFailure } from '../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  createCanonicalOrcaSessionResolver,
  createChatOrcaSessionIdResolver
} from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  readAgentSessionRecordStore
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { chatWorkerDispatches } from '../runtime/orchestration/workers/turn-stops/chat-worker-error-escalation'
import {
  isSenderOwnRejection,
  type ChatRequestError
} from '../runtime/orchestration/workers/turn-stops/chat-worker-error-words'
import { isBotBackgroundRun } from './bot-background-run-records'
import { botHomeOfChat } from './bot-conversation-acts-for'
import { botHomeMailSession } from './bot-mail-chat'

export type BotSideChatFailureContext = {
  error: ChatRequestError | null
  why: 'failed' | 'failed-continues'
  reason?: string
}

export function sideChatFailureAlertId(
  root: string,
  failure: Pick<StructuredAgentSessionRequestFailure, 'kind' | 'id'>
): string {
  return `msg_sidechatfail_${createHash('sha256')
    .update(JSON.stringify([root, failure.kind, failure.id]))
    .digest('hex')
    .slice(0, 24)}`
}

function isAutomationOwnChat(
  runtime: Pick<OrcaRuntimeService, 'listAutomationRuns' | 'showAutomation'>,
  root: string,
  rootOf: (sessionId: string) => string
): boolean {
  for (const run of runtime.listAutomationRuns()) {
    if (!run.chatSessionId || rootOf(run.chatSessionId) !== root) {
      continue
    }
    try {
      if (runtime.showAutomation(run.automationId).bot?.runsIn !== 'chat') {
        return true
      }
    } catch {
      // Deleted automation: cannot distinguish a run's own chat from a targeted side chat.
    }
  }
  return false
}

async function isFailureStillLatest(
  host: Pick<StructuredAgentSessionHost, 'currentWork' | 'journalReads'>,
  failure: Pick<StructuredAgentSessionRequestFailure, 'sessionId' | 'kind' | 'id' | 'outcome'>,
  currentFence: number | undefined
): Promise<boolean> {
  try {
    const work = await host.currentWork(failure.sessionId)
    if (work && (work.working || work.activeTurn !== null)) {
      return false
    }
    const reads = await host.journalReads(failure.sessionId)
    const latest = (await reads.statusState(currentFence)).latestRequest
    if (!latest || latest.kind !== failure.kind) {
      return false
    }
    if (failure.outcome !== 'interruption' && latest.turnState === 'running') {
      return false
    }
    if (failure.kind === 'refused-send') {
      return latest.id === failure.id
    }
    const item = await reads.item(failure.id)
    const turn = item ? readAgentJournalTurn(item.body) : null
    return turn !== null && latest.id === turn.turnId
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
  const currentBot = runtime.bots.list().find((entry) => entry.id === bot.id)
  if (!currentBot) {
    return
  }
  const store = readAgentSessionRecordStore()
  const rootOf = createChatOrcaSessionIdResolver(store)
  const root = createCanonicalOrcaSessionResolver(store)(failure.sessionId)
  if (botHomeOfSession(currentBot, failure.sessionId, rootOf) !== null) {
    return
  }
  const record = store?.getRecord(failure.sessionId) ?? null
  if (record && clearedInto(record) !== null) {
    return
  }
  if (
    isBotBackgroundRun(runtime.lookAround, record ?? { sessionId: failure.sessionId }) ||
    (root !== failure.sessionId && isBotBackgroundRun(runtime.lookAround, { sessionId: root }))
  ) {
    return
  }
  if (isAutomationOwnChat(runtime, root, rootOf)) {
    return
  }
  const db = runtime.getOrchestrationDb()
  if (chatWorkerDispatches(failure.sessionId, db).length > 0) {
    return
  }
  const id = sideChatFailureAlertId(root, failure)
  if (db.getMessageById(id)) {
    return
  }
  const host = getStructuredAgentSessionHost()
  if (!host || !(await isFailureStillLatest(host, failure, record?.currentFence))) {
    return
  }
  const homeSessionId = await botHomeMailSession(
    runtime,
    currentBot,
    botHomeOfChat(runtime, currentBot, failure.sessionId)
  )
  const workAfter = await host.currentWork(failure.sessionId)
  if (
    !isOrcaSessionId(homeSessionId) ||
    !runtime.bots.list().some((entry) => entry.id === currentBot.id) ||
    rootOf(homeSessionId) === root ||
    db.getMessageById(id) ||
    chatWorkerDispatches(failure.sessionId, db).length > 0 ||
    (workAfter !== null && (workAfter.working || workAfter.activeTurn !== null))
  ) {
    return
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
  db.insertMessage({ id, from, to, type: 'status', subject, body })
  runtime.notifyMessageArrived(to, 'status')
}
