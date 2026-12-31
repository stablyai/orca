import { botRequestsTurnAnswered } from '../../../bots/requests/bot-turn-answered-requests'
import { readJournalDomainAcceptedSendOfRow } from '../chat-reads/journal-domain-send-and-prompt-reads'
import { readJournalDomainTurnAttribution } from '../chat-reads/journal-domain-turn-attribution'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../items/journal-domain-item'
import { readJournalDomainOperationWindow } from './journal-domain-operation-window'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { codexTurnLifecycleIdentity } from '../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentTurnAnchors } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'

// #47529: opening one ended turn of a bot group room reads it through the operation window. Guards
// the bounded read: the rows and sends it returns stay fixed however many turns the chat ran after
// it. The tally counts rows returned to our code, not work inside SQLite; each send read is pinned to
// its index and was checked to key on it with EXPLAIN QUERY PLAN in review. Reverting the bound makes
// the count grow with the later turns. #47789's look-back contract counts work inside SQLite instead,
// through a function wrapped around the rows it tests.

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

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

/** A chat of `turns` finished turns, each opened by its own send. */
function chat(
  turns: number,
  linkedAt: (index: number) => boolean = () => true,
  /** This send is handed over and never answered: no dispatch, no turn. */
  unansweredAt?: number | readonly number[],
  /** Sends before this index were recovered in doubt after a crash: unknown, never unanswered. */
  recoveredBelow = 0,
  /** Tool calls the last turn ran, as a long agent turn does. */
  lastTurnTools = 0,
  /** Messages the last turn wrote, as a long agent turn does. */
  lastTurnMessages = 0,
  /** Every send in one family: a chain (each shares a provider id with one neighbour and a card with
   *  the other), one queued card they all carry, or one answering turn they all name (the newest).
   *  Or `unsettled`: every send before the newest ten handed over, and never known answered. */
  family?: 'chain' | 'card' | 'answered' | 'unsettled' | 'handover'
): Database {
  const chained = family === 'chain'
  const directory = mkdtempSync(join(tmpdir(), 'orca-operation-window-'))
  directories.push(directory)
  // These contracts count SQL work. Avoid flushing each schema change to disk for every chat.
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`).run()
  let now = 1_800_000_000_000
  // Populate the whole chat in one transaction.
  const transaction = (run: () => void) => run()
  db.exec('BEGIN IMMEDIATE')
  for (let index = 0; index < turns; index += 1) {
    const linked = linkedAt(index)
    const id = `m${index}`
    const turn = codexTurnLifecycleIdentity('chat', `turn-${index}`)
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: `ask ${index}` }]
    }
    transaction(() =>
      applyJournalDomainSubmission(
        db,
        directory,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId: id,
            body,
            payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
            fence: 1,
            origin: 'client',
            source: { kind: 'user' },
            handoverRecorded: true,
            // Each send carried a queued card, as agent mail to a member chat does.
            queuedMessageId:
              family === 'card'
                ? 'card'
                : chained
                  ? `card-${Math.floor(index / 2)}`
                  : `card-${index}`
          }
        },
        facts,
        now++
      )
    )
    if (family === 'handover') {
      applyJournalDomainDispatch(
        db,
        target,
        {
          kind: 'dispatch',
          input: { clientMessageId: id, fence: 1, state: 'pending', turnScope: { kind: 'thread' } }
        },
        now++
      )
    }
    if (typeof unansweredAt === 'number' ? index === unansweredAt : unansweredAt?.includes(index)) {
      continue
    }
    transaction(() =>
      applyJournalDomainDispatch(
        db,
        target,
        {
          kind: 'dispatch',
          input:
            index < recoveredBelow || (family === 'unsettled' && index < turns - 10)
              ? {
                  clientMessageId: id,
                  fence: 1,
                  state: 'unknown',
                  ...(index < recoveredBelow ? { recovered: true as const } : {})
                }
              : {
                  clientMessageId: id,
                  fence: 1,
                  state: 'accepted',
                  providerIdentity: {
                    provider: 'codex',
                    threadId: 'thread',
                    turnId: 'echo',
                    ordinal: chained ? Math.floor((index + 1) / 2) : index
                  },
                  ...(linked
                    ? {
                        answeredInTurn: {
                          turn:
                            family === 'answered'
                              ? codexTurnLifecycleIdentity('chat', `turn-${turns - 1}`)
                              : turn,
                          via: 'start' as const
                        }
                      }
                    : {})
                }
        },
        now++
      )
    )
    transaction(() =>
      applyJournalDomainItem(
        db,
        target,
        {
          kind: 'item',
          identity: turn,
          body: {
            kind: 'turn',
            turnId: `turn-${index}`,
            state: 'completed',
            outcome: 'success',
            ...(linked ? { userItemId: agentJournalSubmissionKey(id) } : {})
          },
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        now++
      )
    )
  }
  for (let message = 0; message < lastTurnMessages; message += 1) {
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: `note-${message}` },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'note' }] },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  }
  for (let call = 0; call < lastTurnTools; call += 1) {
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: `call-${call}` },
        body: {
          kind: 'tool-call',
          name: 'shell',
          callId: `call-${call}`,
          input: {},
          state: 'completed'
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  }
  db.exec('COMMIT')
  return db
}

function openFirstTurn(db: Database, ...operationIds: string[]) {
  const scope = new JournalSqlScope(db, 'chat', 'epoch')
  const { snapshot } = readJournalDomainOperationWindow(scope, {
    operationIds,
    anchorsOnly: true,
    throughAnchoredTurns: true
  })
  // The whole-chat read of the same operation, for the rows of its own turn.
  const whole = readJournalDomainOperationWindow(new JournalSqlScope(db, 'chat', 'epoch'), {
    operationIds
  }).snapshot
  return { snapshot, whole, examined: scope.work.rows }
}

const turnZero = (items: readonly { itemId: string; sequence: number }[], end: number) =>
  items.filter((item) => item.sequence < end).map((item) => item.itemId)

it('opens one old turn with the same work however many turns followed it', () => {
  for (const turns of [10, 100]) {
    const db = chat(turns)
    for (const operationId of ['m0', 'card-0']) {
      const { snapshot, whole, examined } = openFirstTurn(db, operationId)
      expect(examined).toBe(16)
      // Its own send, and the next turn's, whose prompt sits just before where that turn opens.
      expect(snapshot.submissions.map((send) => send.clientMessageId)).toEqual(['m0', 'm1'])
      const turnIds = snapshot.items.flatMap((item) =>
        item.body.kind === 'turn' ? [item.body.turnId] : []
      )
      expect(turnIds).toEqual(['turn-0'])
      // The same rows the whole-chat read holds up to where the next turn opens.
      const end = Math.max(...snapshot.items.map((item) => item.sequence)) + 1
      expect(turnZero(snapshot.items, end)).toEqual(turnZero(whole.items, end))
    }
    db.close()
  }
})

// #47529: reading a Bot reply scanned all sends when handover moved a prompt past its submission.
it('reads the latest Bot reply without scanning every earlier send', () => {
  const db = chat(420, () => true, undefined, 0, 0, 0, 'handover')
  const scope = new JournalSqlScope(db, 'chat', 'epoch')
  const { snapshot } = readJournalDomainOperationWindow(scope, {
    turnIds: ['turn-419'],
    withoutToolOutput: true
  })
  db.close()
  expect(snapshot.submissions.map((send) => send.clientMessageId)).toEqual(['m418', 'm419'])
  expect(scope.work.rows).toBeLessThanOrEqual(18)
})

// #47878: an unanswered send must still place its turn without pulling in the whole chat.
it('keeps an old prompt and its next turn without the intervening history', () => {
  for (const turns of [20, 200]) {
    const db = chat(turns, undefined, 0)
    try {
      const { snapshot, complete } = readJournalDomainOperationWindow(
        new JournalSqlScope(db, 'chat', 'epoch'),
        { latestTurns: 2 }
      )
      expect(complete).toBe(false)
      expect(snapshot.items).toHaveLength(8)
      expect(snapshot.items[0]?.itemId).toBe(agentJournalSubmissionKey('m0'))
      expect(snapshot.items[1]?.body).toMatchObject({ turnId: 'turn-1' })
      expect(snapshot.submissions[0]?.dispatchState).toBe('pending')
    } finally {
      db.close()
    }
  }
})

it('credits the request before nine reports even after another turn opens', async () => {
  const db = chat(16, undefined, 0, 0, 0, 0, 'handover')
  try {
    const mail = db.prepare(`UPDATE journal_items SET payload_json=json_set(payload_json,
      '$.body.from',json_object('kind','agent','senders',json_array(),'orchestration',
      json_object('message','mail-notice','messages',json_array(json_object('messageId',?)))))
      WHERE item_id=?`)
    for (let i = 0; i < 16; i++) {
      mail.run(
        i === 0 || i === 5 ? `request-${i}` : `report-${i}`,
        agentJournalSubmissionKey(`m${i}`)
      )
    }
    const scope = new JournalSqlScope(db, 'chat', 'epoch')
    const answered = await botRequestsTurnAnswered(
      {
        acceptedSendOfRow: async (id) => readJournalDomainAcceptedSendOfRow(scope, id),
        operationWindow: async (anchors) => readJournalDomainOperationWindow(scope, anchors),
        turnAttribution: async (id, through) => readJournalDomainTurnAttribution(scope, id, through)
      },
      'turn-14',
      (id) => (id.startsWith('request-') ? [id] : []),
      { reportFallback: true }
    )
    expect(answered).toEqual(['request-5'])
  } finally {
    db.close()
  }
})

it.each(['provider', 'canonical'])('keeps the late %s opener over a waiting prompt', (form) => {
  const db = chat(16, undefined, [0, 1, 15], 0, 0, 0, 'handover')
  try {
    db.exec('BEGIN IMMEDIATE')
    const providerIdentity = {
      provider: 'codex',
      threadId: 'thread',
      turnId: 'late',
      ordinal: 0
    } as const
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'accept-late',
        input: { clientMessageId: 'm1', state: 'accepted', fence: 1, providerIdentity }
      },
      1_800_000_000_100
    )
    const identity = codexTurnLifecycleIdentity('chat', 'late')
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity,
        body: {
          kind: 'turn',
          turnId: 'late',
          state: 'completed',
          outcome: 'success',
          userItemId:
            form === 'canonical'
              ? agentJournalSubmissionKey('m1')
              : agentJournalItemKey(providerIdentity)
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      1_800_000_000_101
    )
    db.exec('COMMIT')
    const { snapshot } = readJournalDomainOperationWindow(
      new JournalSqlScope(db, 'chat', 'epoch'),
      {
        latestTurns: 8,
        turnShape: true
      }
    )
    const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
    expect(anchors.get(agentJournalItemKey(identity))).toBe(agentJournalSubmissionKey('m1'))
  } finally {
    db.close()
  }
})
