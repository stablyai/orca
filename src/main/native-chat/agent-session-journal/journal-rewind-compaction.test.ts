import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { agentSessionCompactionRow } from '../../../shared/agent-session/conversation-context/agent-session-compaction'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentJournalTurnBody } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  agentSessionCompactionRewindTargets,
  agentSessionRewindTargetIds
} from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-targets'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionCompactBody } from '../agent-session-wire/operations/structured-agent-session-command-turn'
import { planJournalDomainRewindCut } from './journal-domain-rewind-cut'
import { removeJournalDomainRewindSuffix } from './journal-domain-rewind-removal'
import { readTestJournalSnapshot } from './journal-observation.test-support'
import { JournalSqlScope } from './journal-sql-scope'
import { SqlAgentSessionJournal } from './journal-sql-store'

const SESSION = '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f'
let root: string | undefined

afterEach(async () => {
  await closeTestAgentSessionRecordStores()
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('cuts a Codex rewind to a /compact ahead of its own provider turn and message', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-journal-rewind-compaction-'))
  const journal = await SqlAgentSessionJournal.open({
    database: await openTestAgentSessionDatabase(root),
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread')
    }
  })
  const write = { fence: 1, ownerFence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  const prompt = (turnId: string) => ({
    identity: { provider: 'codex' as const, threadId: 'thread', turnId, ordinal: 0 },
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: turnId }]
    } satisfies AgentJournalMessageItem
  })
  const before = prompt('turn-1')
  await journal.appendItem(before.identity, before.body, write)

  const body = structuredAgentSessionCompactBody(undefined, true)
  await journal.appendSubmission({
    clientMessageId: 'cmd',
    body,
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body),
    fence: 1,
    origin: 'client',
    source: { kind: 'user' },
    handoverRecorded: true
  })
  const { turn, running } = await journal.openCommand({
    clientMessageId: 'cmd',
    fence: 1,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    submittedAt: 1
  })
  await journal.appendItem(
    turn.identity,
    agentJournalTurnBody({ ...running, state: 'completed', providerTurnId: 'turn-2' }),
    write
  )
  const marker = { provider: 'orca' as const, clientMessageId: 'codex-compaction:turn-2' }
  await journal.appendItem(marker, agentSessionCompactionRow(), {
    ...write,
    turnScope: { kind: 'turn', turnItemId: turn.itemId }
  })
  const after = prompt('turn-3')
  await journal.appendItem(after.identity, after.body, write)

  const command = agentJournalSubmissionKey('cmd')
  const snapshot = await readTestJournalSnapshot(journal)
  const eligible = agentSessionRewindTargetIds(snapshot, 0)
  expect([...agentSessionCompactionRewindTargets(snapshot.items, eligible)]).toEqual([
    [agentJournalItemKey(marker), command]
  ])
  expect((await journal.reads.rewindTarget(command)).eligible).toBe(true)
  const cut = await journal.reads.rewindCut({
    itemId: command,
    provider: 'codex',
    nativeId: 'thread'
  })
  expect(cut).toMatchObject({ beforeTurnId: 'turn-2', keptTurnId: 'turn-1' })

  // The removal the completed rewind runs, on the writer's own tables.
  const db = new Database(join(root, 'agent-session-domain.db'))
  db.exec('BEGIN IMMEDIATE')
  const scope = new JournalSqlScope(db, SESSION, snapshot.cursor.epoch)
  const plan = planJournalDomainRewindCut(scope, {
    itemId: command,
    provider: 'codex',
    nativeId: 'thread'
  })!
  const sequence = snapshot.cursor.sequence + 1
  removeJournalDomainRewindSuffix(scope, plan.membership, 0, sequence, sequence, undefined)
  const kept = db
    .prepare('SELECT item_id FROM journal_items WHERE session_id=? AND hidden=0')
    .all(SESSION)
  db.exec('ROLLBACK')
  db.close()
  expect(kept.map((row) => row.item_id)).toEqual([agentJournalItemKey(before.identity)])
})
