import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/items/journal-domain-item'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { readJournalDomainTurnAttribution } from '../native-chat/agent-session-journal/chat-reads/journal-domain-turn-attribution'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import { JournalSqlScope } from '../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import Database from '../sqlite/sync-database'
import type { ConversationChat } from './external-conversation-chat'
import { endedTurn, turnOpenerOf } from './external-conversation-ended-turn'

// STA-25186 (regression from #61239): resolving a background follow-up's origin opener via
// turnOpenerOf previously issued an unbounded operationWindow scan from the origin turn through
// the head, scaling linearly with intervening turns and failing past the 64 MiB reply limit.
// Guards the indexed turnAttribution point lookup: operation-window calls and returned items stay
// fixed regardless of history depth. Reverting turnOpenerOf back to operationWindow makes
// operationWindowCalls jump and operationWindowItems grow linearly with turnsBetween.

const SESSION_ID = 'example-perf-session'
const WORKSPACE_ID = 'example-perf-workspace'
const CLAUDE_SESSION = 'example-claude-session'
const EPOCH = 'e1'
const THREAD = {
  source: 'slack' as const,
  externalId: 'T0EXAMPLE:C0EXAMPLE:1700000100.000100:U0EXAMPLE'
}

const dirs: string[] = []
const dbs: Database[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function seedHistory(turnsBetween: number) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-turn-opener-perf-'))
  dirs.push(dir)
  const db = new Database(join(dir, 'journal.sqlite'))
  dbs.push(db)
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)`
  ).run(WORKSPACE_ID, SESSION_ID, EPOCH)

  const target = { sessionId: SESSION_ID, epoch: EPOCH }
  const facts = {
    identity: {
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'claude' as const,
      providerHandle: null
    }
  }
  let now = 1_700_000_000_000

  const addUserTurn = (tag: string, body: AgentJournalMessageItem) => {
    const clientMessageId = `msg-${tag}`
    const userUuid = `u-${tag}`
    const userItemId = agentJournalSubmissionKey(clientMessageId)
    const turnIdentity = claudeTurnLifecycleIdentity(CLAUDE_SESSION, userUuid)
    const turnItemId = agentJournalItemKey(turnIdentity)
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint(SESSION_ID, body),
          fence: 1,
          handoverRecorded: true,
          origin: 'client',
          source: { kind: 'user' }
        }
      },
      facts,
      now++
    )
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId,
          state: 'accepted',
          providerIdentity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: userUuid },
          fence: 1
        }
      },
      now++
    )
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: turnIdentity,
        body: { kind: 'turn', turnId: userUuid, state: 'completed', userItemId, startedAt: now },
        options: { turnScope: AGENT_JOURNAL_THREAD_SCOPE, fence: 1, observedAt: now }
      },
      now++
    )
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: `a-${tag}` },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: `Reply ${tag}` }]
        },
        options: { turnScope: { kind: 'turn', turnItemId }, fence: 1, observedAt: now }
      },
      now++
    )
    return { userItemId, turnItemId }
  }

  let originOpenerId = ''
  let originTurnItemId = ''
  const followupTurnId = 'wake-followup-1'

  db.exec('BEGIN IMMEDIATE')
  try {
    const origin = addUserTurn('origin', {
      kind: 'message',
      role: 'user',
      origin: 'connector',
      connectorConversation: THREAD,
      connectorDelivery: {
        account: 'acct-example',
        conversation: THREAD,
        deliveryId: 'del-origin'
      },
      blocks: [{ type: 'text', text: 'Run background check' }]
    })
    originOpenerId = origin.userItemId
    originTurnItemId = origin.turnItemId

    for (let i = 0; i < turnsBetween; i += 1) {
      addUserTurn(`gap-${i}`, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `Intervening turn ${i}` }]
      })
    }

    const followupIdentity = claudeTurnLifecycleIdentity(CLAUDE_SESSION, followupTurnId)
    const followupTurnItemId = agentJournalItemKey(followupIdentity)
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: followupIdentity,
        body: {
          kind: 'turn',
          turnId: followupTurnId,
          state: 'completed',
          originTurnItemId,
          startedAt: now
        },
        options: { turnScope: AGENT_JOURNAL_THREAD_SCOPE, fence: 1, observedAt: now }
      },
      now++
    )
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'a-followup' },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Background task finished.' }]
        },
        options: {
          turnScope: { kind: 'turn', turnItemId: followupTurnItemId },
          fence: 1,
          observedAt: now
        }
      },
      now++
    )
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(SESSION_ID, EPOCH)
  const cursor = { epoch: EPOCH, sequence: Number(head?.last_sequence ?? 0) }

  const ops: string[] = []
  let operationWindowItems = 0
  const reads = journalSqlReads(
    {
      point: async (req) => {
        ops.push(req.operation.kind)
        const result = readJournalSqlPoint(db, req)
        if (result.kind === 'operation-window') {
          operationWindowItems += result.window.snapshot.items.length
        }
        return result
      }
    },
    SESSION_ID
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: endedTurn/turnOpenerOf only call journalReads.
  const chat = { journalReads: async () => reads } as unknown as ConversationChat

  return {
    db,
    chat,
    cursor,
    originOpenerId,
    originTurnItemId,
    followupTurnId,
    ops,
    operationWindowItems: () => operationWindowItems
  }
}

describe('turnOpenerOf and endedTurn origin resolution perf contract (STA-25186)', () => {
  it('turnOpenerOf uses one indexed turn-attribution point read and zero history scans at 5 and 200 intervening turns', async () => {
    for (const turnsBetween of [5, 200]) {
      const h = seedHistory(turnsBetween)
      const opener = await turnOpenerOf(h.chat, SESSION_ID, h.originTurnItemId)
      expect(opener?.itemId).toBe(h.originOpenerId)
      expect(h.ops).toEqual(['turn-attribution'])
      expect(h.operationWindowItems()).toBe(0)

      const scope = new JournalSqlScope(h.db, SESSION_ID, EPOCH)
      const direct = readJournalDomainTurnAttribution(
        scope,
        h.originTurnItemId,
        Number.MAX_SAFE_INTEGER
      )
      expect(direct.opener?.itemId).toBe(h.originOpenerId)
      expect(scope.work.rows).toBe(0)
    }
  })

  it('endedTurn resolves a distant origin opener without a second operation-window scan at 5 and 200 intervening turns', async () => {
    for (const turnsBetween of [5, 200]) {
      const h = seedHistory(turnsBetween)
      const result = await endedTurn(h.chat, SESSION_ID, h.followupTurnId, h.cursor)
      expect(result.originOpener?.itemId).toBe(h.originOpenerId)
      expect(h.ops.filter((kind) => kind === 'operation-window')).toHaveLength(1)
      expect(h.ops.filter((kind) => kind === 'turn-attribution')).toHaveLength(1)
      // Only the predecessor turn (user + turn + assistant) plus the follow-up turn (turn + assistant).
      expect(h.operationWindowItems()).toBe(5)
    }
  })
})
