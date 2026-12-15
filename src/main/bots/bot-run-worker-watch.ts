// Mail/worker snapshot reading and still-waiting owner alerts for bot runs.
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem,
  type AgentJournalTurnLifecycle
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { orchestrationMailNotice } from '../../shared/agent-session/journal/agent-session-message-source'
import type { BotRunResults } from '../automations/bot-automation-launch'
import {
  notifyAutomationRunStillWaiting,
  resolveAutomationRunNoticeRecipient,
  runtimeNoticeDeps
} from '../automations/observation/automation-run-owner-notice'
import { workerActivityOf } from '../external-conversations/external-conversation-worker-activities'
import type { ConversationWorkerActivity } from '../external-conversations/external-conversation-workers'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import { isUnsettledQueuedMessage } from '../native-chat/agent-session-journal/queued-messages/queued-message-table'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { sqliteUtcDateTime } from '../runtime/orchestration/db/connector-workers/connector-worker-candidates'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readConnectorWorkerActivity } from '../runtime/rpc/methods/orchestration/worker/connector-worker-activity'
import { requireStructuredHost } from './bot-chat-session'
import { notifyBotCouldNotFinish, runtimeBotOwnerNotice } from './bot-could-not-finish'
import { botOwnerNoticeText } from './bot-owner-notice-copy'
import { isRestartContinuationBody, type RunBackgroundWorkState } from './bot-run-background-work'

export type BotRunWorkersSnapshot = {
  workerActivity: ConversationWorkerActivity
  matchedMailMessageIds: ReadonlySet<string>
  hasUnreadMail: boolean
}
export type BotRunWorkersReader = (
  sessionId: string,
  since: string,
  messageIds: readonly string[]
) => Promise<BotRunWorkersSnapshot>

const NO_WORKERS: BotRunWorkersSnapshot = {
  workerActivity: 'none',
  matchedMailMessageIds: new Set(),
  hasUnreadMail: false
}
const mailIdsOf = (b: AgentJournalRenderItem['body']) =>
  b.kind === 'message'
    ? (orchestrationMailNotice(b.from)?.messages.map((m) => m.messageId) ?? [])
    : []

export async function readRunBackgroundInputs(
  host: Pick<StructuredAgentSessionHost, 'journalReads'> & {
    reads?: Partial<Pick<StructuredAgentSessionHost['reads'], 'readBackgroundWork'>>
  },
  sessionId: string,
  items: readonly AgentJournalRenderItem[],
  sent: { itemId: string; turn: AgentJournalTurnLifecycle },
  signal: AbortSignal,
  readWorkers?: BotRunWorkersReader
): Promise<RunBackgroundWorkState> {
  const journalIds = items
    .slice(Math.max(0, items.findIndex((i) => i.itemId === sent.itemId) + 1))
    .flatMap((i) => (isRootAgentJournalItem(i) ? mailIdsOf(i.body) : []))
  const listed = await host
    .journalReads(sessionId)
    .then((r) => r.queue({ kind: 'list', facts: { reopenFloor: null } }, { signal }))
    .catch(() => null)
  const unsettled = listed?.kind === 'list' ? listed.cards.filter(isUnsettledQueuedMessage) : []
  const queuedIds = unsettled.flatMap((c) => mailIdsOf(c.body))
  const sinceMs = Math.min(sent.turn.requestedAt ?? Infinity, sent.turn.startedAt ?? Infinity)
  const workers = readWorkers
    ? await readWorkers(
        sessionId,
        sqliteUtcDateTime(Number.isFinite(sinceMs) ? sinceMs : Date.now()),
        [...journalIds, ...queuedIds]
      ).catch((): BotRunWorkersSnapshot => ({ ...NO_WORKERS, workerActivity: 'unverifiable' }))
    : NO_WORKERS
  return {
    backgroundBlocking: host.reads?.readBackgroundWork?.(sessionId).blocking ?? false,
    workerActivity: workers.workerActivity,
    hasUnreadOrQueuedMail:
      workers.hasUnreadMail || queuedIds.some((id) => workers.matchedMailMessageIds.has(id)),
    matchedMailMessageIds: workers.matchedMailMessageIds,
    queuedContinuation: unsettled.some((c) => isRestartContinuationBody(c.body))
  }
}

export function runtimeBotRunWorkerReader(
  runtime: OrcaRuntimeService
): BotRunWorkersReader | undefined {
  return typeof runtime.getOrchestrationDb !== 'function'
    ? undefined
    : async (sessionId, since, messageIds) => {
        const db = runtime.getOrchestrationDb()
        const mail = db
          ? await orchestrationReader().read(db, 'botRunWorkerMail', {
              sessionId,
              since,
              messageIds
            })
          : null
        if (!mail?.hasDispatches) {
          return NO_WORKERS
        }
        const acts = await readConnectorWorkerActivity(runtime, [sessionId], { since })
        const raw = workerActivityOf(acts.get(sessionId) ?? []).activity
        return {
          workerActivity: raw === 'idle' && mail.hasUnreportedOpenDispatch ? 'working' : raw,
          matchedMailMessageIds: new Set(mail.matchedMessageIds),
          hasUnreadMail: mail.hasUnreadMail
        }
      }
}

export async function runtimeBotRunStillWaiting(
  runtime: OrcaRuntimeService,
  input: Parameters<NonNullable<BotRunResults['stillWaiting']>>[0]
): Promise<void> {
  const { automation, run, bot, sessionId, turnItemId } = input
  const recipient = resolveAutomationRunNoticeRecipient(run, automation, runtime.bots?.list() ?? [])
  const body = botOwnerNoticeText('stillWaiting', { automation: automation.name })
  const sent = recipient
    ? notifyAutomationRunStillWaiting(
        runtimeNoticeDeps(runtime),
        recipient,
        run,
        automation.name,
        turnItemId
      ) === 'sent'
    : await requireStructuredHost(runtime)
        .then(async (host) => {
          const { journal } = await host.conversation(sessionId)
          const res = await journal.appendItem(
            { provider: 'orca', clientMessageId: `still-waiting:${run.id}:${turnItemId}` },
            { kind: 'status', text: body },
            {
              fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
              turnScope: AGENT_JOURNAL_THREAD_SCOPE
            }
          )
          return res.revision === 1
        })
        .catch(
          (err: unknown) => (
            console.warn('[bots] could not write still-waiting note in run chat', err),
            false
          )
        )
  if (sent) {
    notifyBotCouldNotFinish(
      runtimeBotOwnerNotice(runtime),
      bot,
      automation,
      { title: bot.name, body },
      sessionId
    )
  }
}
