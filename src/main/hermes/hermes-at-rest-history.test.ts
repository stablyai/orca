import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '#shared/agent-session/journal/agent-session-journal-types'
import { AcpStructuredSessionAdapter } from '../acp/session/acp-structured-session-adapter'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { importLegacyTranscriptIntoJournal } from '../native-chat/agent-session-journal/history-import/journal-legacy-import'
import { openStructuredAgentSessionConversationJournal } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { refreshOpenStructuredAgentSessionAtRestHistory } from '../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import type { StructuredAgentSessionHostSession } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { recordingStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { StructuredAgentRegistration } from '../native-chat/agent-session-wire/providers/structured-agent-registry'
import {
  readHermesChatTranscript,
  readHermesChatTranscriptWithAliases
} from '../native-chat/transcript-history/hermes/transcript-hermes-sqlite'
import SyncDatabase from '../sqlite/sync-database'
import { HERMES_LAUNCH_SPEC } from './hermes-acp-launch-spec'

const readTranscriptSpy = vi.fn((args: { dbPath: string; sessionId: string }) =>
  Promise.resolve(readHermesChatTranscript(args))
)
const readTranscriptWithAliasesSpy = vi.fn((args: { dbPath: string; sessionId: string }) =>
  Promise.resolve(readHermesChatTranscriptWithAliases(args))
)

vi.mock('../ai-vault/scanners/hermes/session-scanner-hermes-worker', () => ({
  readHermesChatTranscriptViaWorker: (args: { dbPath: string; sessionId: string }) =>
    readTranscriptSpy(args),
  readHermesChatTranscriptWithAliasesViaWorker: (args: { dbPath: string; sessionId: string }) =>
    readTranscriptWithAliasesSpy(args)
}))

const NOW = 1_800_000_000_000
const BASE_TS = 1_797_190_000

const cleanupPaths: string[] = []
const cleanupClosers: (() => Promise<void>)[] = []

afterEach(async () => {
  readTranscriptSpy.mockClear()
  readTranscriptWithAliasesSpy.mockClear()
  for (const close of cleanupClosers.splice(0)) {
    await close()
  }
  for (const root of cleanupPaths.splice(0)) {
    await closeTestAgentSessionDatabase(join(root, 'state'))
    await rm(root, { recursive: true, force: true })
  }
})

function createHermesStateDb(dbPath: string): SyncDatabase {
  const db = new SyncDatabase(dbPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      model TEXT,
      model_config TEXT,
      parent_session_id TEXT,
      started_at REAL NOT NULL,
      ended_at REAL,
      end_reason TEXT,
      title TEXT,
      last_activity_at REAL,
      hidden INTEGER DEFAULT 0,
      archived INTEGER DEFAULT 0,
      transcript_revision INTEGER DEFAULT 0
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      tool_call_id TEXT,
      tool_calls TEXT,
      reasoning TEXT,
      reasoning_content TEXT,
      timestamp REAL NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      compacted INTEGER NOT NULL DEFAULT 0,
      _compressed_summary INTEGER NOT NULL DEFAULT 0,
      display_order INTEGER,
      message_uid TEXT,
      display_metadata TEXT
    );
    CREATE TABLE session_turn_leases (
      session_id TEXT PRIMARY KEY,
      holder TEXT NOT NULL,
      platform TEXT NOT NULL,
      expires_at REAL NOT NULL
    );
    CREATE TABLE state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
  return db
}

function buildHermesRecord(
  sessionId: string,
  hermesHome: string,
  providerSessionId: string
): AgentSessionRecord {
  return {
    schemaVersion: 2,
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'git-worktree'
    },
    provider: 'hermes',
    providerHandleChain: [
      {
        linkId: 'link-1',
        handle: {
          agent: 'hermes',
          transport: 'acp',
          nativeId: providerSessionId
        },
        origin: 'adopted',
        mintedAtFence: 1,
        observedAt: NOW
      }
    ],
    accountHome: { variable: 'HERMES_HOME', path: hermesHome },
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: NOW,
      lastRenewedAt: NOW,
      handoffOperationId: null,
      claimKeyId: 'key-1',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: NOW,
    updatedAt: NOW
  }
}

async function listAllJournalBodies(
  journal: StructuredAgentSessionHostSession['journal']
): Promise<AgentJournalItemBody[]> {
  const bodies: AgentJournalItemBody[] = []
  await journal.reads.visitItems(
    { kinds: ['message', 'tool-call', 'turn', 'status'] },
    (_, __, body) => {
      bodies.push(body)
    }
  )
  return bodies
}

function bodyText(body: AgentJournalItemBody): string {
  if (body.kind !== 'message') {
    return body.kind
  }
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

function buildHermesRegistration(dataDirectory: string): StructuredAgentRegistration {
  const unexpected = () => Promise.reject(new Error('unexpected ACP child start'))
  const adapter = new AcpStructuredSessionAdapter({
    spec: HERMES_LAUNCH_SPEC,
    dataDirectory,
    resolveLaunch: unexpected,
    readLaunch: unexpected,
    connect: () => {
      throw new Error('unexpected ACP child start')
    }
  })
  return {
    definition: {
      agent: 'hermes',
      handleTransport: 'acp',
      accountHomeVariable: 'HERMES_HOME',
      instructionsEachStart: true,
      capabilities: {
        rewind: false,
        compact: true,
        threadGoal: false,
        contextUsage: true,
        imagePrompts: true,
        steering: 'queue',
        approvalEnforcement: 'orca'
      },
      restingOptions: {
        acceptsKey: () => false,
        fallbackModels: () => null,
        effortDefaultsToModel: false
      }
    },
    adapter
  }
}

async function setupHermesHarness(sessionId: string, providerSessionId: string) {
  const root = await mkdtemp(join(tmpdir(), 'orca-hermes-reconcile-'))
  cleanupPaths.push(root)
  const dbPath = join(root, 'state.db')
  const db = createHermesStateDb(dbPath)
  cleanupClosers.push(async () => {
    HERMES_LAUNCH_SPEC.forgetAtRestHistory?.(sessionId)
    db.close()
  })

  const record = buildHermesRecord(sessionId, root, providerSessionId)
  const view = agentSessionConversationView(record)
  const journalDatabase = await openTestAgentSessionDatabase(join(root, 'state'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const store = {
    getConversation: () => view,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined
  }
  const registration = buildHermesRegistration(join(root, 'data'))
  const agents = {
    registration: (agent: string) => (agent === 'hermes' ? registration : null)
  }

  const openAtRest = async () => {
    const opened = (
      await openStructuredAgentSessionConversationJournal({ journalDatabase, logger, store }, view)
    ).session
    cleanupClosers.push(async () => {
      await opened.journal.close()
    })
    return opened
  }

  const refresh = async (opened: StructuredAgentSessionHostSession) => {
    const sessions = new Map<string, StructuredAgentSessionHostSession>([[sessionId, opened]])
    await refreshOpenStructuredAgentSessionAtRestHistory(
      {
        deps: {
          store,
          logger,
          agents
        },
        sessions,
        isStarting: () => false
      },
      sessionId
    )
  }

  return { db, dbPath, openAtRest, refresh, root }
}

describe('Hermes at-rest history refresh and compacted sessions (#90655)', () => {
  it('catches up 135 post-compaction WAL rows for a TUI-owned 1133-row Hermes session on reopen', async () => {
    const providerSessionId = '20261213_220000_tui90655'
    const harness = await setupHermesHarness('chat-90655-wal', providerSessionId)
    const { db, dbPath } = harness

    db.prepare(
      `INSERT INTO sessions (id, source, model, started_at, title, last_activity_at, hidden, archived)
       VALUES (?, 'tui', 'gpt-5', ?, 'Long TUI session', ?, 0, 0)`
    ).run(providerSessionId, BASE_TS, BASE_TS + 998)
    db.prepare(
      `INSERT INTO session_turn_leases (session_id, holder, platform, expires_at)
       VALUES (?, 'tui-pid-42', 'tui', ?)`
    ).run(providerSessionId, BASE_TS + 99_999)

    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, _compressed_summary, display_order, message_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    // 997 compacted rows + 1 compressed summary row = 998 rows at initial adoption.
    for (let i = 1; i <= 997; i++) {
      insertMessage.run(
        providerSessionId,
        i % 2 === 1 ? 'user' : 'assistant',
        `compacted message ${i}`,
        BASE_TS + i,
        0,
        1,
        0,
        i,
        `uid-${i}`
      )
    }
    insertMessage.run(
      providerSessionId,
      'user',
      '[CONTEXT COMPACTION — REFERENCE ONLY] Summary of 997 messages.',
      BASE_TS + 998,
      1,
      0,
      1,
      998,
      'uid-summary-998'
    )

    const opened = await harness.openAtRest()
    const imported = await importLegacyTranscriptIntoJournal({
      journal: opened.journal,
      agent: 'hermes',
      sessionId: providerSessionId,
      fence: 1,
      options: { filePath: dbPath }
    })
    expect(imported.ok).toBe(true)
    expect((await listAllJournalBodies(opened.journal)).length).toBe(998)

    // Hermes TUI continues in the terminal and appends 135 newer rows in WAL mode.
    for (let i = 1; i <= 135; i++) {
      const id = 998 + i
      insertMessage.run(
        providerSessionId,
        i % 2 === 1 ? 'user' : 'assistant',
        `post-compaction message ${i}`,
        BASE_TS + id,
        1,
        0,
        0,
        id,
        `uid-${id}`
      )
    }
    db.prepare(
      'UPDATE sessions SET last_activity_at = ?, transcript_revision = 2 WHERE id = ?'
    ).run(BASE_TS + 1133, providerSessionId)

    readTranscriptWithAliasesSpy.mockClear()
    await harness.refresh(opened)

    const items = await listAllJournalBodies(opened.journal)
    expect(items.length).toBe(1133)
    expect(bodyText(items[997]!)).toContain('[CONTEXT COMPACTION')
    expect(bodyText(items[998]!)).toBe('post-compaction message 1')
    expect(bodyText(items[1132]!)).toBe('post-compaction message 135')
    expect(readTranscriptWithAliasesSpy).toHaveBeenCalledTimes(1)

    // Unchanged state.db + state.db-wal must hit the stat cache with zero extra SQLite reads.
    await harness.refresh(opened)
    expect(readTranscriptWithAliasesSpy).toHaveBeenCalledTimes(1)
    expect((await listAllJournalBodies(opened.journal)).length).toBe(1133)
  })

  it('deduplicates carried tail rows when in-place compaction happens after initial adoption', async () => {
    const providerSessionId = '20261213_221000_carry'
    const harness = await setupHermesHarness('chat-90655-carry', providerSessionId)
    const { db, dbPath } = harness

    db.prepare(
      `INSERT INTO sessions (id, source, model, started_at, title, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', ?, 'Carry test', ?)`
    ).run(providerSessionId, BASE_TS, BASE_TS + 20)

    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, _compressed_summary, display_order, message_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (let i = 1; i <= 20; i++) {
      insertMessage.run(
        providerSessionId,
        i % 2 === 1 ? 'user' : 'assistant',
        `turn message ${i}`,
        BASE_TS + i,
        1,
        0,
        0,
        i,
        `uid-${i}`
      )
    }

    const opened = await harness.openAtRest()
    const imported = await importLegacyTranscriptIntoJournal({
      journal: opened.journal,
      agent: 'hermes',
      sessionId: providerSessionId,
      fence: 1,
      options: { filePath: dbPath }
    })
    expect(imported.ok).toBe(true)
    expect((await listAllJournalBodies(opened.journal)).length).toBe(20)

    // In-place compaction: rows 1..17 archived (compacted=1), rows 18..20 carried (originals active=0,compacted=0),
    // summary inserted as row 21, carried live copies inserted as rows 22..24 sharing display_order & message_uid,
    // and 5 post-compaction messages inserted as rows 25..29.
    db.prepare(
      'UPDATE messages SET active = 0, compacted = 1 WHERE session_id = ? AND id <= 17'
    ).run(providerSessionId)
    db.prepare(
      'UPDATE messages SET active = 0, compacted = 0 WHERE session_id = ? AND id BETWEEN 18 AND 20'
    ).run(providerSessionId)
    insertMessage.run(
      providerSessionId,
      'user',
      '[CONTEXT COMPACTION] Summary of 1..17',
      BASE_TS + 21,
      1,
      0,
      1,
      21,
      'uid-summary'
    )
    for (let orig = 18; orig <= 20; orig++) {
      insertMessage.run(
        providerSessionId,
        orig % 2 === 1 ? 'user' : 'assistant',
        `turn message ${orig}`,
        BASE_TS + orig,
        1,
        0,
        0,
        orig,
        `uid-${orig}`
      )
    }
    for (let i = 1; i <= 5; i++) {
      const id = 24 + i
      insertMessage.run(
        providerSessionId,
        i % 2 === 1 ? 'user' : 'assistant',
        `after-carry ${i}`,
        BASE_TS + id,
        1,
        0,
        0,
        id,
        `uid-${id}`
      )
    }

    await harness.refresh(opened)

    const items = await listAllJournalBodies(opened.journal)
    // 20 original + 1 summary + 5 new = 26 (carried rows 18..20 must NOT duplicate).
    expect(items.length).toBe(26)
    expect(bodyText(items[19]!)).toBe('turn message 20')
    expect(bodyText(items[20]!)).toBe('[CONTEXT COMPACTION] Summary of 1..17')
    expect(bodyText(items[25]!)).toBe('after-carry 5')
  })

  it('follows compression continuations of a branched session whose model_config inherits _branched_from', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-hermes-branch-compress-'))
    cleanupPaths.push(root)
    const dbPath = join(root, 'state.db')
    const db = createHermesStateDb(dbPath)
    cleanupClosers.push(async () => {
      db.close()
    })

    const inheritedConfig = JSON.stringify({ _branched_from: 'ancestor-session' })
    db.prepare(
      `INSERT INTO sessions (id, source, model, model_config, parent_session_id, started_at, ended_at, end_reason, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', ?, 'ancestor-session', ?, ?, 'compression', ?)`
    ).run('branch-1', inheritedConfig, BASE_TS, BASE_TS + 100, BASE_TS + 100)
    db.prepare(
      `INSERT INTO sessions (id, source, model, model_config, parent_session_id, started_at, ended_at, end_reason, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', ?, 'branch-1', ?, NULL, NULL, ?)`
    ).run('branch-1-cont', inheritedConfig, BASE_TS + 101, BASE_TS + 200)

    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_order, message_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    insertMessage.run('branch-1', 'user', 'before rotation', BASE_TS + 1, 1, 0, 1, 'u1')
    insertMessage.run('branch-1-cont', 'assistant', 'after rotation', BASE_TS + 102, 1, 0, 2, 'u2')

    const messages = readHermesChatTranscript({ dbPath, sessionId: 'branch-1' })
    expect(messages?.map((m) => m.blocks[0])).toEqual([
      { type: 'text', text: 'before rotation' },
      { type: 'text', text: 'after rotation' }
    ])
  })

  it('skips at-rest catch-up once Orca itself has run a turn on the adopted chat', async () => {
    const providerSessionId = '20261213_222000_orca_owned'
    const harness = await setupHermesHarness('chat-90655-orca-turn', providerSessionId)
    const { db, dbPath } = harness

    db.prepare(
      `INSERT INTO sessions (id, source, model, started_at, title, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', ?, 'Owned test', ?)`
    ).run(providerSessionId, BASE_TS, BASE_TS + 2)
    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_order, message_uid)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?)`
    )
    insertMessage.run(providerSessionId, 'user', 'initial prompt', BASE_TS + 1, 1, 'u1')
    insertMessage.run(providerSessionId, 'assistant', 'initial reply', BASE_TS + 2, 2, 'u2')

    const opened = await harness.openAtRest()
    await importLegacyTranscriptIntoJournal({
      journal: opened.journal,
      agent: 'hermes',
      sessionId: providerSessionId,
      fence: 1,
      options: { filePath: dbPath }
    })

    // Record an Orca-owned ACP turn in the journal.
    const userItem = await opened.journal.appendItem(
      { provider: 'orca', clientMessageId: 'orca-msg-1' },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'sent from orca' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await opened.journal.appendItem(
      {
        provider: 'legacy',
        agent: 'hermes',
        sessionId: 'chat-90655-orca-turn',
        recordId: `turn-lifecycle:p:${providerSessionId}:prompt:orca-msg-1`
      },
      {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'completed',
        outcome: 'success',
        startedAt: NOW,
        completedAt: NOW + 100,
        userItemId: userItem.itemId
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    // External row written later in state.db (e.g. by ACP itself).
    insertMessage.run(providerSessionId, 'user', 'sent from orca', BASE_TS + 3, 3, 'u3')

    await harness.refresh(opened)

    const items = await listAllJournalBodies(opened.journal)
    expect(items.map(bodyText)).toEqual([
      'initial prompt',
      'initial reply',
      'sent from orca',
      'turn'
    ])
  })

  it('catches up only C:4 without duplicating P:2 when pre-upgrade journal saved [P:1, C:3] after compression', async () => {
    const parentId = '20261213_223000_parent'
    const childId = '20261213_223100_child'
    const harness = await setupHermesHarness('chat-90655-preupgrade-full', parentId)
    const { db } = harness

    db.prepare(
      `INSERT INTO sessions (id, source, model, parent_session_id, started_at, ended_at, end_reason, title, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', NULL, ?, ?, 'compression', 'Compressed TUI', ?)`
    ).run(parentId, BASE_TS, BASE_TS + 10, BASE_TS + 10)
    db.prepare(
      `INSERT INTO sessions (id, source, model, parent_session_id, started_at, ended_at, end_reason, title, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', ?, ?, NULL, NULL, 'Compressed TUI', ?)`
    ).run(childId, parentId, BASE_TS + 11, BASE_TS + 20)

    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_order, message_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    // P:1 (archived prompt), P:2 (archived reply), C:3 (live carried copy of P:2).
    insertMessage.run(parentId, 'user', 'question 1', BASE_TS + 1, 0, 1, 1, 'uid-p1')
    insertMessage.run(parentId, 'assistant', 'carried reply', BASE_TS + 2, 0, 1, 2, 'uid-carry')
    insertMessage.run(childId, 'assistant', 'carried reply', BASE_TS + 2, 1, 0, 1, 'uid-carry')

    // Seed journal exactly as pre-upgrade main (5c5656f88) imported it: [P:1, C:3].
    const opened = await harness.openAtRest()
    await opened.journal.write({
      kind: 'epoch-replace',
      reason: 'legacy_import',
      fence: 1,
      items: [
        {
          identity: {
            provider: 'legacy',
            agent: 'hermes',
            sessionId: parentId,
            recordId: `${parentId}:1`
          },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'question 1' }] },
          observedAt: (BASE_TS + 1) * 1000,
          ownerFence: 0
        },
        {
          identity: {
            provider: 'legacy',
            agent: 'hermes',
            sessionId: parentId,
            recordId: `${childId}:3`
          },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'carried reply' }]
          },
          observedAt: (BASE_TS + 2) * 1000,
          ownerFence: 0
        }
      ]
    })

    // Append C:4 after upgrade.
    insertMessage.run(childId, 'user', 'follow-up C4', BASE_TS + 20, 1, 0, 2, 'uid-c4')

    await harness.refresh(opened)

    const items = await listAllJournalBodies(opened.journal)
    expect(items.map(bodyText)).toEqual(['question 1', 'carried reply', 'follow-up C4'])
  })

  it('recognizes alias C:3 and appends C:4 when pre-upgrade journal holds only [C:3] without P:1', async () => {
    const parentId = '20261213_223200_parent'
    const childId = '20261213_223300_child'
    const harness = await setupHermesHarness('chat-90655-preupgrade-only-c3', parentId)
    const { db } = harness

    db.prepare(
      `INSERT INTO sessions (id, source, model, parent_session_id, started_at, ended_at, end_reason, title, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', NULL, ?, ?, 'compression', 'Compressed TUI', ?)`
    ).run(parentId, BASE_TS, BASE_TS + 10, BASE_TS + 10)
    db.prepare(
      `INSERT INTO sessions (id, source, model, parent_session_id, started_at, ended_at, end_reason, title, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', ?, ?, NULL, NULL, 'Compressed TUI', ?)`
    ).run(childId, parentId, BASE_TS + 11, BASE_TS + 20)

    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_order, message_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    // P:1 (archived reply) carried to C:2 (live copy) — journal holds only C:2.
    insertMessage.run(
      parentId,
      'assistant',
      'carried reply',
      BASE_TS + 2,
      0,
      1,
      1,
      'uid-carry-only'
    )
    insertMessage.run(childId, 'assistant', 'carried reply', BASE_TS + 2, 1, 0, 1, 'uid-carry-only')

    const opened = await harness.openAtRest()
    await opened.journal.write({
      kind: 'epoch-replace',
      reason: 'legacy_import',
      fence: 1,
      items: [
        {
          identity: {
            provider: 'legacy',
            agent: 'hermes',
            sessionId: parentId,
            recordId: `${childId}:2`
          },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'carried reply' }]
          },
          observedAt: (BASE_TS + 2) * 1000,
          ownerFence: 0
        }
      ]
    })

    // Append C:3 after upgrade.
    insertMessage.run(childId, 'user', 'follow-up C3', BASE_TS + 20, 1, 0, 2, 'uid-c3')

    await harness.refresh(opened)

    const items = await listAllJournalBodies(opened.journal)
    expect(items.map(bodyText)).toEqual(['carried reply', 'follow-up C3'])
  })

  it('matches intermediate aliases across multi-compaction carries and multi-part reasoning+text rows', async () => {
    const p = '20261213_223400_p'
    const c1 = '20261213_223500_c1'
    const c2 = '20261213_223600_c2'
    const harness = await setupHermesHarness('chat-90655-multi-carry', p)
    const { db } = harness

    const insertSession = db.prepare(
      `INSERT INTO sessions (id, source, model, parent_session_id, started_at, ended_at, end_reason, title, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', ?, ?, ?, ?, 'Multi-carry', ?)`
    )
    insertSession.run(p, null, BASE_TS, BASE_TS + 10, 'compression', BASE_TS + 10)
    insertSession.run(c1, p, BASE_TS + 11, BASE_TS + 20, 'compression', BASE_TS + 20)
    insertSession.run(c2, c1, BASE_TS + 21, null, null, BASE_TS + 30)

    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, reasoning, timestamp, active, compacted, display_order, message_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    // P:1 -> C1:2 -> C2:3 (multi-part reasoning + text carried twice).
    insertMessage.run(
      p,
      'assistant',
      'final answer',
      'chain of thought',
      BASE_TS + 2,
      0,
      1,
      1,
      'uid-multi'
    )
    insertMessage.run(
      c1,
      'assistant',
      'final answer',
      'chain of thought',
      BASE_TS + 2,
      0,
      1,
      1,
      'uid-multi'
    )
    insertMessage.run(
      c2,
      'assistant',
      'final answer',
      'chain of thought',
      BASE_TS + 2,
      1,
      0,
      1,
      'uid-multi'
    )

    // Pre-upgrade journal was imported after compression 1, so it saved C1:2:reasoning and C1:2:text.
    const opened = await harness.openAtRest()
    await opened.journal.write({
      kind: 'epoch-replace',
      reason: 'legacy_import',
      fence: 1,
      items: [
        {
          identity: {
            provider: 'legacy',
            agent: 'hermes',
            sessionId: p,
            recordId: `${c1}:2:reasoning`
          },
          body: {
            kind: 'message',
            role: 'reasoning',
            blocks: [{ type: 'text', text: 'chain of thought' }]
          },
          observedAt: (BASE_TS + 2) * 1000,
          ownerFence: 0
        },
        {
          identity: {
            provider: 'legacy',
            agent: 'hermes',
            sessionId: p,
            recordId: `${c1}:2:text`
          },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'final answer' }]
          },
          observedAt: (BASE_TS + 2) * 1000,
          ownerFence: 0
        }
      ]
    })

    // Append C2:4 after compression 2.
    insertMessage.run(
      c2,
      'user',
      'after second compression',
      null,
      BASE_TS + 30,
      1,
      0,
      2,
      'uid-c2-4'
    )

    await harness.refresh(opened)

    const items = await listAllJournalBodies(opened.journal)
    expect(items.map(bodyText)).toEqual([
      'chain of thought',
      'final answer',
      'after second compression'
    ])
  })

  it('aborts later commits of a split catch-up when an Orca submission lands between commits', async () => {
    const providerSessionId = '20261213_224000_split'
    const harness = await setupHermesHarness('chat-90655-split-guard', providerSessionId)
    const { db, dbPath } = harness

    db.prepare(
      `INSERT INTO sessions (id, source, model, started_at, title, last_activity_at)
       VALUES (?, 'tui', 'gpt-5', ?, 'Split batch test', ?)`
    ).run(providerSessionId, BASE_TS, BASE_TS + 1)

    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_order, message_uid)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?)`
    )
    insertMessage.run(providerSessionId, 'user', 'seed message', BASE_TS + 1, 1, 'uid-seed')

    const opened = await harness.openAtRest()
    const imported = await importLegacyTranscriptIntoJournal({
      journal: opened.journal,
      agent: 'hermes',
      sessionId: providerSessionId,
      fence: 1,
      options: { filePath: dbPath }
    })
    expect(imported.ok).toBe(true)

    // Append 1,030 messages (> HISTORY_CATCH_UP_MAX_OPERATIONS = 1,024) so reconciliation splits into 2 commit plans.
    for (let i = 1; i <= 1030; i++) {
      insertMessage.run(
        providerSessionId,
        i % 2 === 1 ? 'user' : 'assistant',
        `split msg ${i}`,
        BASE_TS + 1 + i,
        1 + i,
        `uid-split-${i}`
      )
    }

    // Inject an Orca submission + turn immediately after commit 1 lands, before commit 2 runs.
    const originalAppendSteps = opened.journal.appendSteps.bind(opened.journal)
    let commitCount = 0
    opened.journal.appendSteps = async (...args) => {
      const result = await originalAppendSteps(...args)
      commitCount += 1
      if (commitCount === 1) {
        const userItem = await opened.journal.appendItem(
          { provider: 'orca', clientMessageId: 'mid-split-send' },
          { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'live orca send' }] },
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        await opened.journal.appendItem(
          {
            provider: 'legacy',
            agent: 'hermes',
            sessionId: 'chat-90655-split-guard',
            recordId: `turn-lifecycle:p:${providerSessionId}:prompt:mid-split-send`
          },
          {
            kind: 'turn',
            turnId: 'turn-mid-split',
            state: 'completed',
            outcome: 'success',
            startedAt: NOW,
            completedAt: NOW + 10,
            userItemId: userItem.itemId
          },
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      }
      return result
    }

    await harness.refresh(opened)

    const items = await listAllJournalBodies(opened.journal)
    // Commit 1 (1,024 rows) + seed (1) + live Orca user message + turn = 1,027; commit 2 (6 rows) must be aborted.
    expect(commitCount).toBe(1)
    expect(items.length).toBe(1027)
    expect(bodyText(items.at(-2)!)).toBe('live orca send')
    expect(bodyText(items.at(-1)!)).toBe('turn')
  })
})
