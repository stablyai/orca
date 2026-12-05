import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import Database from '../../sqlite/sync-database'
import { applyJournalDomainDispatchCommand } from './journal-domain-dispatch-command'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { journalItemStatusMetadata } from './journal-item-status-metadata'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlRequestStatus } from './journal-sql-status-requests'

// The real writer's admission and rejection rows, with turn R as the provider records it: a Slack
// request R runs, a later send steered into it is refused by the pause before it reached the agent.
// R stays the chat's latest request, so the completion feed announces R's own end (with R's outcome)
// and never the steer's: what a connector hears of R is R's.
const NOW = 1_800_000_000_000
const target = { sessionId: 'chat-1', epoch: 'e' }
let dir = ''
let db: Database
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-paused-steer-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const inWriter = (write: () => void) => {
  db.exec('BEGIN IMMEDIATE')
  write()
  db.exec('COMMIT')
}

const message = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

function admit(messageId: string, at: number): void {
  const body = message(messageId)
  inWriter(() =>
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: messageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
          fence: 1,
          handoverRecorded: true,
          origin: 'client',
          source: { kind: 'user' }
        }
      },
      {
        identity: {
          ...target,
          workspaceId: 'workspace',
          hostId: 'host',
          agent: 'antigravity',
          providerHandle: null
        }
      },
      at
    )
  )
}

/** R's send, as its agent took it. */
function accept(messageId: string, at: number): void {
  inWriter(() =>
    applyJournalDomainDispatchCommand(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId: messageId, fence: 1, state: 'accepted', providerIdentity: null }
      },
      at
    )
  )
}

function reject(messageId: string, fact: SubmissionRejectionFact, at: number): void {
  inWriter(() =>
    applyJournalDomainDispatchCommand(
      db,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId: messageId,
          fence: 1,
          state: 'rejected',
          ...agentSessionFailureWords(fact, { surface: 'rejection' })
        }
      },
      at
    )
  )
}

/** Turn R's row as the provider records it: at its start, revised in place when it ends. */
let rSequence = 0
function turnR(body: Partial<Extract<AgentJournalItemBody, { kind: 'turn' }>>): void {
  const head = Number(
    db.prepare("SELECT last_sequence FROM journal_chat_state WHERE session_id='chat-1'").get()
      ?.last_sequence
  )
  rSequence ||= head + 1
  const item: AgentJournalRenderItem = {
    itemId: 'item:r',
    sequence: rSequence,
    revision: 1,
    observedAt: NOW,
    body: {
      kind: 'turn',
      turnId: 'provider-r',
      state: 'running',
      startedAt: NOW + 10,
      userItemId: agentJournalSubmissionKey('r'),
      ...body
    },
    turnScope: { kind: 'turn', turnItemId: 'item:r' }
  }
  db.prepare("DELETE FROM journal_items WHERE item_id='item:r'").run()
  db.prepare(`INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      root, kind, message_role, command_entry, lifecycle_state, assistant_prose, turn_scope_kind,
      turn_id, turn_item_id, wire_version, payload_json
    ) VALUES('chat-1','e',?,?,1,?,0,1,1,?,?,?,?,?,?,?,'item:r',?,?)`).run(
    'item:r',
    rSequence,
    rSequence,
    'turn',
    ...journalItemStatusMetadata(item),
    'provider-r',
    AGENT_SESSION_ITEM_WIRE_VERSION,
    JSON.stringify(item)
  )
  db.prepare("UPDATE journal_chat_state SET last_sequence=? WHERE session_id='chat-1'").run(
    Math.max(head, rSequence)
  )
}

const latest = () =>
  readJournalSqlRequestStatus(new JournalSqlStatusContext(new JournalSqlScope(db, 'chat-1', 'e')))
    .latestRequest

const PAUSED = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
  selection: { which: 'model', model: 'Gemini 4 Neon' }
})

it.each([
  ['completes', 'success' as const],
  ['fails', 'failure' as const]
])(
  'a paused steer leaves the running turn the latest request, and the turn %s as itself',
  (_c, outcome) => {
    admit('r', NOW)
    accept('r', NOW + 5)
    turnR({})
    admit('steer', NOW + 20)
    reject('steer', PAUSED, NOW + 30)
    // While R runs, R is the request: no settled completion, and none for the steer.
    expect(latest()).toMatchObject({ kind: 'turn', id: 'provider-r', turnState: 'running' })
    turnR({ state: 'completed', outcome, completedAt: NOW + 40 })
    expect(latest()).toMatchObject({ kind: 'turn', id: 'provider-r', outcome })
  }
)

it('still settles a paused send no turn spanned as its own request', () => {
  admit('r', NOW)
  accept('r', NOW + 5)
  turnR({ state: 'completed', outcome: 'success', completedAt: NOW + 15 })
  admit('later', NOW + 20)
  reject('later', PAUSED, NOW + 30)
  expect(latest()).toMatchObject({
    kind: 'refused-send',
    id: agentJournalSubmissionKey('later'),
    outcome: 'failure'
  })
})

it('leaves any other refused steer as today: it is the latest request', () => {
  admit('r', NOW)
  accept('r', NOW + 5)
  turnR({})
  admit('steer', NOW + 20)
  reject('steer', agentSessionFailureFact('modelUnavailable'), NOW + 30)
  expect(latest()).toMatchObject({ kind: 'refused-send', id: agentJournalSubmissionKey('steer') })
})

// S1: R ended while the steer was being prepared, before its refusal. N1: recovery closed R with no
// end time, or as unverifiable. The steer joined R at admission, so R stays the latest request.
it.each([
  [
    'R ended before the refusal',
    { state: 'completed' as const, outcome: 'success' as const, completedAt: NOW + 25 }
  ],
  ['recovery closed R with no end time', { state: 'interrupted' as const }],
  ['recovery marked R unverifiable', { state: 'unverifiable' as const }]
])('a paused steer that joined a running turn never displaces it: %s', (_c, end) => {
  admit('r', NOW)
  accept('r', NOW + 5)
  turnR({})
  admit('steer', NOW + 20)
  turnR(end)
  reject('steer', PAUSED, NOW + 30)
  expect(latest()).toMatchObject({ kind: 'turn', id: 'provider-r' })
})
