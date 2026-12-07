import { join } from 'node:path'
import { vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { codexProviderHandle } from '../../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import Database from '../../../../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../../../../../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../../../../../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../../../../../../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../../../../../../native-chat/agent-session-journal/journal-domain-item'
import { readJournalDomainTurnAttribution } from '../../../../../../native-chat/agent-session-journal/journal-domain-turn-attribution'
import { readJournalDomainAcceptedSendOfRow } from '../../../../../../native-chat/agent-session-journal/journal-domain-send-and-prompt-reads'
import { JournalSqlScope } from '../../../../../../native-chat/agent-session-journal/journal-sql-scope'
import type { ResolveDispatchInput } from '../../../../../../native-chat/agent-session-journal/journal-store-contracts'
import { agentSessionFailureWords } from '../../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { codexTurnLifecycleIdentity } from '../../../../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { botMessageBody } from '../../../../../../bots/bot-run-message-body'
import type { AutomationRunMessage } from '../../../../../../../shared/automations/automation-run-message'

export const WORKSPACE = 'repo::worktree'
/** Another bot's request this host recorded as acting for the owner. */
export const OWNER_REQUEST = 'owner-request'

/** A message the coordinator chat took: the owner typing at the host's window, a Slack person
 *  asking through the conversation, a teammate typing on their own device, an automation's run
 *  made for the owner or for a teammate, or a worker's report. */
type Message =
  | 'owner-typed'
  | 'owner-asked'
  | 'teammate-asked'
  | 'teammate-typed'
  | 'owner-run'
  | 'teammate-run'
  | 'owner-request'
  | 'report'

/** The coordinator's running turn in its real journal: the messages the provider accepted into
 *  it, a send still queued or refused, and an input the turn takes while the start reads it. */
export type Input = {
  accepted: Message[]
  queued?: Message
  refusedSteer?: Message
  steersDuringRead?: Message
  /** Committed after the start's recheck sampled its cursor, before it reads the turn again. */
  steersAfterRecheckCursor?: Message
  turnChangesDuringRead?: true
  idle?: true
}

const text = (id: string) => [{ type: 'text' as const, text: id }]
const slackAsker = (role: 'owner' | 'member') => ({
  source: 'slack' as const,
  userId: role === 'owner' ? 'U1' : 'U2',
  name: role,
  role,
  place: { kind: 'public_channel' as const, id: 'C1' }
})
const automationRun = (home?: string): AutomationRunMessage => ({
  runId: 'automation-run',
  automation: {
    id: 'automation',
    name: 'Nightly',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 0,
    dtstart: 0,
    rrule: 'FREQ=DAILY',
    workspaceId: WORKSPACE
  },
  trigger: 'scheduled',
  instructionsLength: 0,
  ...(home ? { home } : {})
})
function messageBody(id: string, message: Message): AgentJournalMessageItem {
  switch (message) {
    case 'owner-typed':
      return { kind: 'message', role: 'user', blocks: text(id), typedBy: { by: 'host' } }
    case 'teammate-typed':
      return {
        kind: 'message',
        role: 'user',
        blocks: text(id),
        typedBy: { by: 'device', deviceId: 'device-2', accountId: 'account-2', own: false }
      }
    case 'owner-run':
    case 'teammate-run': {
      // As the automation launch sends a run: Orca's own record of whom it was made for.
      const body = botMessageBody(id, {
        memorySource: 'Automation: Nightly',
        automationRun: automationRun(message === 'teammate-run' ? 'account-2' : undefined)
      })
      if (body.kind !== 'message') {
        throw new Error('Expected a run message')
      }
      return body
    }
    case 'owner-asked':
    case 'teammate-asked':
      return {
        kind: 'message',
        role: 'user',
        blocks: text(id),
        origin: 'connector',
        asker: slackAsker(message === 'owner-asked' ? 'owner' : 'member')
      }
    case 'report':
    case 'owner-request':
      return {
        kind: 'message',
        role: 'user',
        blocks: text(id),
        from: {
          kind: 'agent',
          senders: [],
          orchestration: {
            message: 'mail-notice',
            mailbox: 'chat',
            dispatchId: null,
            messages: [
              message === 'owner-request'
                ? { messageId: OWNER_REQUEST, runId: 'run', from: 'bot' }
                : { messageId: `report-${id}`, runId: 'run', from: 'worker' }
            ]
          }
        }
      }
  }
}

/** A real journal for the coordinator chat, read through the same SQL the host's reads run. */
export function coordinatorJournal(directory: string) {
  const journal = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(journal)
  ensureAgentSessionAttachmentClaimTables(journal)
  journal
    .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`)
    .run()
  const target = { sessionId: 'chat', epoch: 'epoch' }
  const facts = {
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'host',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle('thread')
    }
  }
  let now = 1_800_000_000_000
  let ordinal = 0
  let sends = 0
  const transaction = <T>(run: () => T): T => {
    journal.exec('BEGIN IMMEDIATE')
    try {
      const value = run()
      journal.exec('COMMIT')
      return value
    } catch (error) {
      journal.exec('ROLLBACK')
      throw error
    }
  }
  const scope = () => new JournalSqlScope(journal, 'chat', 'epoch')
  const turnIdentity = (turnId: string) => codexTurnLifecycleIdentity('chat', turnId)
  const dispatch = (input: ResolveDispatchInput) =>
    transaction(() =>
      applyJournalDomainDispatch(journal, target, { kind: 'dispatch', input }, now++)
    )
  /** Admit a send; `into` steers it at a running turn, and `verdict` is the provider's answer. */
  const send = (
    message: Message,
    into: string | null,
    verdict: 'started' | 'steered' | 'refused' | 'queued'
  ): string => {
    const id = `m${++sends}`
    const body = messageBody(id, message)
    transaction(() =>
      applyJournalDomainSubmission(
        journal,
        directory,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId: id,
            body,
            payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
            fence: 1,
            ...(message.endsWith('-run')
              ? { origin: 'host' as const }
              : {
                  origin: 'client' as const,
                  source: {
                    kind: message === 'report' || message === 'owner-request' ? 'agent' : 'user'
                  }
                }),
            handoverRecorded: true
          }
        },
        facts,
        now++
      )
    )
    if (verdict === 'queued') {
      return id
    }
    const turn = into ? turnIdentity(into) : null
    dispatch({
      clientMessageId: id,
      fence: 1,
      state: 'pending',
      turnScope: turn ? { kind: 'turn', turnItemId: agentJournalItemKey(turn) } : { kind: 'thread' }
    })
    if (verdict === 'refused') {
      dispatch({
        clientMessageId: id,
        fence: 1,
        state: 'rejected',
        ...agentSessionFailureWords({ kind: 'notSignedIn' }, { surface: 'rejection' })
      })
      return id
    }
    dispatch({
      clientMessageId: id,
      fence: 1,
      state: 'accepted',
      providerIdentity: {
        provider: 'codex',
        threadId: 'thread',
        turnId: 'echo',
        ordinal: ordinal++
      },
      ...(turn ? { answeredInTurn: { turn, via: verdict === 'steered' ? 'steer' : 'start' } } : {})
    })
    return id
  }
  const openTurn = (turnId: string, openerId: string) =>
    transaction(() =>
      applyJournalDomainItem(
        journal,
        target,
        {
          kind: 'item',
          identity: turnIdentity(turnId),
          body: {
            kind: 'turn',
            turnId,
            state: 'running',
            userItemId: agentJournalSubmissionKey(openerId)
          },
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        now++
      )
    )
  const head = () =>
    Number(
      journal.prepare(`SELECT last_sequence FROM journal_chat_state WHERE session_id='chat'`).get()
        ?.last_sequence
    )
  const reads = {
    turnAttribution: vi.fn(async (turnId: string, through: number) =>
      readJournalDomainTurnAttribution(scope(), turnId, through)
    ),
    acceptedSendOfRow: async (itemId: string | null) =>
      readJournalDomainAcceptedSendOfRow(scope(), itemId)
  }
  /** Run the coordinator turn `input` describes; its reads answer as the host's current work. */
  const run = (input: Input | undefined) => {
    let active: string | null = null
    if (input && !input.idle) {
      const [opener = 'owner-typed', ...steers] = input.accepted
      const first = send(opener, 'turn-1', 'started')
      openTurn('turn-1', first)
      active = 'turn-1'
      for (const steer of steers) {
        send(steer, 'turn-1', 'steered')
      }
      if (input.queued) {
        send(input.queued, null, 'queued')
      }
      if (input.refusedSteer) {
        send(input.refusedSteer, 'turn-1', 'refused')
      }
    }
    let workReads = 0
    const currentWorkAtRest = async () => {
      if (++workReads === 2 && input?.steersDuringRead) {
        send(input.steersDuringRead, 'turn-1', 'steered')
      }
      if (workReads === 2 && input?.turnChangesDuringRead) {
        openTurn('turn-2', send('owner-typed', 'turn-2', 'started'))
        active = 'turn-2'
      }
      const turnId = active
      const sequence = head()
      if (workReads === 2 && input?.steersAfterRecheckCursor) {
        send(input.steersAfterRecheckCursor, 'turn-1', 'steered')
      }
      return {
        cursor: { epoch: 'epoch', sequence },
        activeTurn: () =>
          turnId ? { turnId, item: { itemId: agentJournalItemKey(turnIdentity(turnId)) } } : null
      }
    }
    return currentWorkAtRest
  }
  return { reads, run, close: () => journal.close() }
}
