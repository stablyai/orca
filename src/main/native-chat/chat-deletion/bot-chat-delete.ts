import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseMayBeHeld } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { isAgentSessionThreadGoalOpen } from '../../../shared/agent-session/thread-goals/agent-session-thread-goal'
import { agentChildWorkLiveness } from '../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { botHomeOfSession } from '../../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import { isBotBackgroundRun } from '../../bots/bot-background-run-records'
import type { ChatForgetGuard } from '../../runtime/agent-session/records/agent-session-record-forgets'
import { findLinkForSession } from '../../external-conversations/external-conversation-links'
import { sideChatOwesNothingSync } from '../../bots/bot-finished-chat-close'
import { chatHandoffTarget } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { botOfToken } from '../../bots/bot-of-caller'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { CLIENT_ENVIRONMENT_PREFIX } from '../../runtime/orchestration/federation/client-asks/client-ask-environment'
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
  const running = resolveLineageRunningSession(conversationRecordReader(store), chatId)
  if (
    running.kind !== 'here' ||
    running.lineage.length !== ids.length ||
    !running.lineage.every((id) => targets.has(id))
  ) {
    return null
  }
  const stamps = ids.map(store.recordStamp)
  const itemRevision = runtime.botItems.itemWrites.value
  const askers = JSON.stringify(ids.map(formatOrcaSessionAddress))
  const hasPendingMail = (): boolean => {
    const db = runtime.getExistingOrchestrationDb()
    if (!db) {
      return false
    }
    if (
      db.db
        .prepare(
          `SELECT 1 FROM peer_questions_out
           WHERE awaiting = 1 AND asker IN (SELECT value FROM json_each(?1))
           UNION ALL
           SELECT 1 FROM federation_relay_items i
           JOIN peer_mail_conversations c ON c.conversation_id = i.dispatch_id
           WHERE i.direction = 'to_worker' AND i.kind = 'client_ask' AND i.acked_at IS NULL
             AND c.role = 'home' AND c.environment_id LIKE ?2
             AND c.local_party IN (SELECT value FROM json_each(?1))
           LIMIT 1`
        )
        .get(askers, `${CLIENT_ENVIRONMENT_PREFIX}%`)
    ) {
      return true
    }
    const open = db.listOpenBotHandoffs(botId)
    if (!open.length) {
      return false
    }
    return ids.some((id) => {
      const matches = chatHandoffTarget(db, id)
      return open.some(({ message }) => matches(message))
    })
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
      isBotGroupMemberSession(callerSessionId) ||
      isBotBackgroundRun(runtime.lookAround, source) ||
      !botOfHomeWorkspace([caller.bot], source.location.workspaceId)
    ) {
      return false
    }
    const { bot } = caller
    const links = runtime.getExternalConversationSeam()
    const profile = runtime.requireStore()
    return (
      runtime.botItems.itemWrites.value === itemRevision &&
      records.every((record, i) => {
        const { sessionId } = record
        return (
          store.recordStamp(sessionId) === stamps[i] &&
          botOfHomeWorkspace([bot], record.location.workspaceId) !== null &&
          botHomeOfSession(bot, sessionId) === null &&
          !isBotBackgroundRun(runtime.lookAround, record) &&
          !links?.linkForSession(sessionId) &&
          !findLinkForSession(profile, sessionId) &&
          !host.hasSession(sessionId) &&
          !host.reads.agentStarting(sessionId) &&
          !host.reads.startWindingDown(sessionId) &&
          host.reads.subscriberCount(sessionId) === 0 &&
          agentChildWorkLiveness(host.reads.readChildWork(sessionId)) === null &&
          !host.isSessionTabVisible(sessionId) &&
          !runtime.chatTabPeople(sessionId).some((person) => person !== 'owner') &&
          !agentSessionLeaseMayBeHeld(record.lease) &&
          record.lastTurn?.state !== 'open' &&
          !host.deps.hasOpenDispatch?.(record) &&
          !codexPooledRunFromRecord(record) &&
          !providerRelayPlacedRun(record) &&
          !keptProviderRelay(sessionId)
        )
      }) &&
      sideChatOwesNothingSync(runtime, botId, ids, targets) &&
      !hasPendingMail()
    )
  }
  if (!stillAllowed()) {
    return null
  }
  return {
    beforeCommit: stillAllowed,
    inJournalLanes: async () => {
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
        if (
          submissions.length ||
          (summary.status !== null && summary.status !== 'idle') ||
          summary.openAsyncQuestion ||
          isAgentSessionThreadGoalOpen((await reads.threadGoalSource()).goal) ||
          (await reads.usageLimitSweepCut())
        ) {
          return false
        }
      }
      return true
    }
  }
}
