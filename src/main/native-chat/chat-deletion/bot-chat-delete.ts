import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseMayBeHeld } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { agentChildWorkLiveness } from '#shared/agent-status/child-work/agent-status-child-work-liveness'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { isBotBackgroundRun } from '../../bots/automations/bot-background-run-records'
import type { ChatForgetGuard } from '../../runtime/agent-session/records/agent-session-record-forgets'
import { chatPersonOf } from '../../bots/team-share/chat-tab-person'
import { isThreadLinkedChat } from '../../bots/chats/bot-finished-chat-close'
import { sideChatKeptBecause } from '../../bots/chats/bot-chat-close-request'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { botOfToken } from '../../bots/access/bot-of-caller'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { journalSqlReads } from '../agent-session-journal/journal-sql-reads'
import type { StructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-host'
import { keptProviderRelay } from '../../provider-relay/app-provider-relays'
import { providerRelayPlacedRun } from '../../provider-relay/provider-relay-placed-records'
import { codexPooledRunFromRecord } from '../../codex/app-server/shared-servers/codex-shared-server-kept-runs'

export type BotChatDeleteRequest = { botId: string; botToken: string; callerSessionId: string }

/** A bot may forget a chat already at rest. Never stop a session to make it eligible. */
export function botChatDeletionGuard(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  chatId: string,
  records: readonly AgentSessionRecord[],
  request: BotChatDeleteRequest
): ChatForgetGuard | null {
  const { botId, botToken, callerSessionId } = request
  const { store, journalDatabase } = host.deps
  const ids = records.map((record) => record.sessionId)
  const targets = new Set(ids)
  if (!ids.every(isOrcaSessionId) || !targets.has(chatId) || targets.has(callerSessionId)) {
    return null
  }
  const reader = conversationRecordReader(store)
  const running = resolveLineageRunningSession(reader, chatId)
  if (
    running.kind !== 'here' ||
    running.lineage.length !== ids.length ||
    !running.lineage.every((id) => targets.has(id))
  ) {
    return null
  }
  const stamps = ids.map(store.recordStamp)
  const itemRevision = runtime.botItems.itemWrites.value
  const mailClear = async (): Promise<boolean> => {
    const db = runtime.parts.orchestration.getExistingOrchestrationDb()
    return !db || !(await orchestrationReader().read(db, 'botChatPendingMail', { botId, ids }))
  }
  const stillAllowed = (): boolean => {
    const caller = botOfToken(runtime, botToken, undefined)
    const source = store.getRecord(callerSessionId)
    if (
      caller.kind !== 'bot' ||
      caller.bot.id !== botId ||
      caller.bot.paused ||
      caller.bot.allowChatDeletion !== true ||
      !source ||
      !host.hasSession(callerSessionId) ||
      chatPersonOf(runtime, runtime.bots.list(), callerSessionId).starter !== 'owner' ||
      isBotGroupMemberSession(callerSessionId) ||
      isBotBackgroundRun(runtime.lookAround, source) ||
      !botOfHomeWorkspace([caller.bot], source.location.workspaceId)
    ) {
      return false
    }
    const { bot } = caller
    return (
      runtime.botItems.itemWrites.value === itemRevision &&
      !isThreadLinkedChat(runtime, ids) &&
      records.every((record, i) => {
        const { sessionId } = record
        return (
          store.recordStamp(sessionId) === stamps[i] &&
          botOfHomeWorkspace([bot], record.location.workspaceId) !== null &&
          !isBotBackgroundRun(runtime.lookAround, record) &&
          !host.hasSession(sessionId) &&
          !host.reads.agentStarting(sessionId) &&
          !host.reads.startWindingDown(sessionId) &&
          agentChildWorkLiveness(host.reads.readChildWork(sessionId)) === null &&
          !host.tabs.isSessionTabVisible(sessionId) &&
          !agentSessionLeaseMayBeHeld(record.lease) &&
          record.lastTurn?.state !== 'open' &&
          !host.deps.hasOpenDispatch?.(record) &&
          !codexPooledRunFromRecord(record) &&
          !providerRelayPlacedRun(record) &&
          !keptProviderRelay(sessionId) &&
          isOrcaSessionId(sessionId) &&
          sideChatKeptBecause(runtime, host, reader, bot, sessionId, ids, targets) === null
        )
      })
    )
  }
  if (!stillAllowed()) {
    return null
  }
  return {
    mailClear,
    beforeCommit: stillAllowed,
    inJournalLanes: async () => {
      if (!(await mailClear())) {
        return false
      }
      const items = await runtime.botItems.existingStore()
      if (items && (await items.openInChats(botId, ids, 1)).total !== 0) {
        return false
      }
      for (const id of ids) {
        const reads = journalSqlReads(journalDatabase.readers, id)
        // Waiting and returned cards can hold unsent text without an unsettled submission.
        const queue = await reads.queue({ kind: 'list', facts: { reopenFloor: null } })
        if (queue.kind !== 'list' || queue.cards.length !== 0) {
          return false
        }
        const { submissions } = await reads.input({ kind: 'unsettled-submissions' })
        const { summary } = await reads.statusState()
        const { goal } = await reads.threadGoalSource()
        if (
          submissions.length ||
          (summary.status !== null && summary.status !== 'idle') ||
          summary.openAsyncQuestion ||
          (goal !== null && goal.status !== 'complete') ||
          (await reads.usageLimitSweepCut())
        ) {
          return false
        }
      }
      return true
    }
  }
}
