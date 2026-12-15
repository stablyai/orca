import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
<<<<<<< HEAD:src/main/ai-vault/scanners/topo-journal/session-scanner-topo-journal.test.ts
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type * as TopoJournalWorker from './session-scanner-topo-journal-worker'

const workerClientHolder = vi.hoisted(
  (): { current: TopoJournalWorker.TopoJournalSqliteWorkerClient | null } => ({ current: null })
)

vi.mock('./session-scanner-topo-journal-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof TopoJournalWorker>()
  const require = createRequire(import.meta.url)
  const loader = require.resolve('tsx/cjs')
  const entry = resolve('src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts')
  const client = () => {
    workerClientHolder.current ??= new actual.TopoJournalSqliteWorkerClient({
      workerFactory: () =>
        spawnWorkerThread(`require(${JSON.stringify(loader)}); require(${JSON.stringify(entry)})`, {
          name: 'topo-foreign-sqlite-reader',
          eval: true,
          execArgv: ['--conditions=topo-source']
        })
    })
    return workerClientHolder.current
  }
  return {
    ...actual,
    getTopoJournalSqliteClient: async () => client(),
    discoverTopoJournalRowsViaWorker: (
      args: Parameters<typeof actual.discoverTopoJournalRowsViaWorker>[0]
    ) => client().discover(args),
    parseTopoJournalSessionViaWorker: (
      args: Parameters<typeof actual.parseTopoJournalSessionViaWorker>[0]
    ) => client().parse(args),
    captureTopoJournalSessionViaWorker: (
      args: Parameters<typeof actual.captureTopoJournalSessionViaWorker>[0]
    ) => client().capture(args)
  }
})
=======

vi.mock('./session-scanner-orca-journal-worker', async (importOriginal) =>
  (await import('./session-scanner-orca-journal-worker.test-fixture')).realOrcaJournalWorker(
    await importOriginal()
  )
)
import { disposeRealOrcaJournalWorker } from './session-scanner-orca-journal-worker.test-fixture'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal.test.ts
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  canContinueAiVaultSessionInNewSession,
  prepareAiVaultSessionContinuation
} from '../../../../shared/ai-vault/resume/ai-vault-session-continuation'
import type { AiVaultSearchResponse } from '../../../../shared/ai-vault/search/ai-vault-search-types'
import { isTopoJournalSessionPath } from '../../../../shared/ai-vault/session-display/topo-journal-session-path'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { ensureJournalTextTailTable } from '../../../native-chat/agent-session-journal/database/journal-text-tail-schema'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { SessionSearchDirectoryListings } from '../../../ai-vault-search/discovery/session-search-directory-listings'
import { registerSessionSearchIndexConsumer } from '../../../ai-vault-search/indexing/session-search-index-consumer'
import { runSessionSearchPass } from '../../../ai-vault-search/indexing/session-search-pass'
import { SessionSearchEngine } from '../../../ai-vault-search/query/session-search-engine'
import {
  searchSessionService,
  setSessionSearchService
} from '../../../ai-vault-search/session-search-service-registry'
import { SessionSearchStore } from '../../../ai-vault-search/storage/session-search-store'
import { validateAiVaultSessionDeleteTarget } from '../../deletion/session-delete-target'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import { isolatedScanRoots } from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'
import {
  finalizeUnprojectedSearchResponse,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSearchResponse,
  projectStructuredAiVaultSessions,
  searchWithStructuredOwners
} from '../../structured-sessions/structured-session-ownership'
import { installChats } from '../../structured-sessions/structured-session-ownership.test-support'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'

type SeedMessage = {
  itemId: string
  ordinal: number
  role: 'user' | 'assistant'
  text: string
  createdAt?: number
  tailText?: string
}

type SeedChat = {
  record: AgentSessionRecord
  lastActivityAt: number
  lastSequence: number
  messages: readonly SeedMessage[]
  forgotten?: boolean
}

function acpHandle(agent: 'devin' | 'cursor', nativeId: string): AgentSessionProviderHandle {
  return { transport: 'acp', agent, nativeId }
}

function makeRecord(overrides: {
  sessionId: string
  provider: AgentSessionRecord['provider']
  workspaceId: string
  workspaceKind?: 'git-worktree' | 'folder'
  launchDirectory?: string
  conversationName?: string
  handle?: AgentSessionProviderHandle
  createdAt?: number
}): AgentSessionRecord {
  const base = agentSessionRecordFixture()
  const handle = overrides.handle ?? acpHandle('devin', `native-${overrides.sessionId}`)
  return {
    ...base,
    sessionId: overrides.sessionId,
    provider: overrides.provider,
    createdAt: overrides.createdAt ?? 1_775_000_000_000,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: overrides.workspaceId,
      workspaceKind: overrides.workspaceKind ?? 'git-worktree'
    },
    ...(overrides.launchDirectory ? { launchDirectory: overrides.launchDirectory } : {}),
    ...(overrides.conversationName ? { conversationName: overrides.conversationName } : {}),
    providerHandleChain: [
      {
        ...base.providerHandleChain[0]!,
        linkId: `link-${overrides.sessionId}`,
        handle
      }
    ]
  }
}

function seedJournalDb(dbPath: string, chats: readonly SeedChat[]): void {
  const db = new Database(dbPath)
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    ensureJournalTextTailTable(db)
    for (const chat of chats) {
      const { sessionId } = chat.record
      const workspaceId = chat.record.location.workspaceId
      db.prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)').run(
        sessionId,
        JSON.stringify(chat.record)
      )
      db.prepare(
        `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
         VALUES (?, ?, 'epoch-1', ?, 1, ?)`
      ).run(sessionId, workspaceId, chat.lastSequence, chat.lastActivityAt)
      if (chat.forgotten) {
        db.prepare('INSERT INTO agent_session_store_meta(key, value) VALUES (?, ?)').run(
          `journal.forgotten-chat:${sessionId}`,
          '{}'
        )
      }
      for (const message of chat.messages) {
        const observedAt = message.createdAt ?? chat.lastActivityAt
        const payload = {
          itemId: message.itemId,
          revision: 1,
          sequence: message.ordinal,
          observedAt,
          body: {
            kind: 'message',
            role: message.role,
            blocks: [{ type: 'text', text: message.text }]
          }
        }
        db.prepare(
          `INSERT INTO journal_items(
             session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
             owner_fence, hidden, root, kind, message_role, payload_json
           ) VALUES (?, 'epoch-1', ?, ?, 1, ?, 0, 1, 0, 1, 'message', ?, ?)`
        ).run(
          sessionId,
          message.itemId,
          message.ordinal,
          message.ordinal,
          message.role,
          JSON.stringify(payload)
        )
        if (message.tailText) {
          db.prepare(
            `INSERT INTO journal_text_tail(
               session_id, epoch, item_id, seq, text, saved_chars, folded_chars, saved_hash, skeleton
             ) VALUES (?, 'epoch-1', ?, 2, ?, 0, 0, '', '')`
          ).run(sessionId, message.itemId, message.tailText)
        }
      }
    }
  } finally {
    db.close()
  }
}

describe('Topo journal session scanner & search indexing', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'topo-journal-scanner-'))
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    setStructuredAgentSessionHost(null)
  })

  afterEach(async () => {
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    setStructuredAgentSessionHost(null)
    await rm(root, { recursive: true, force: true })
  })

  afterAll(disposeRealOrcaJournalWorker)

  it('recovers tabless embedded Devin ACP chats across worktree and folder scopes while filtering empty/forgotten chats', async () => {
    const roots = isolatedScanRoots(root)
    const worktreePath = join(root, 'repo-wt')
    const folderPath = join(root, 'folder-ws')
    const devinWt = makeRecord({
      sessionId: '832199e5-dead-4eef-b001-000000000001',
      provider: 'devin',
      workspaceId: `repo-1::${worktreePath}`,
      launchDirectory: worktreePath,
      conversationName: 'Devin PR audit',
      handle: acpHandle('devin', 'devin-native-wt-1')
    })
    const devinFolder = makeRecord({
      sessionId: '832199e5-dead-4eef-b001-000000000002',
      provider: 'devin',
      workspaceId: 'folder:fw-1',
      workspaceKind: 'folder',
      handle: acpHandle('devin', 'devin-native-folder-1')
    })
    const emptyDevin = makeRecord({
      sessionId: '832199e5-dead-4eef-b001-000000000003',
      provider: 'devin',
      workspaceId: `repo-1::${worktreePath}`,
      launchDirectory: worktreePath,
      handle: acpHandle('devin', 'devin-native-empty')
    })
    const forgottenDevin = makeRecord({
      sessionId: '832199e5-dead-4eef-b001-000000000004',
      provider: 'devin',
      workspaceId: `repo-1::${worktreePath}`,
      launchDirectory: worktreePath,
      handle: acpHandle('devin', 'devin-native-forgotten')
    })

    // Note: agent_session_tabs is intentionally empty (matches closed/tabless #48979 state).
    seedJournalDb(roots.topoJournalDbPath, [
      {
        record: devinWt,
        lastActivityAt: 1_775_000_050_000,
        lastSequence: 42,
        messages: [
          { itemId: 'm1', ordinal: 1, role: 'user', text: 'Audit the close race' },
          {
            itemId: 'm2',
            ordinal: 2,
            role: 'assistant',
            text: 'Found tab_not_found in ',
            tailText: 'retireStructuredAgentSessionTab.'
          }
        ]
      },
      {
        record: devinFolder,
        lastActivityAt: 1_775_000_040_000,
        lastSequence: 12,
        messages: [
          { itemId: 'f1', ordinal: 1, role: 'user', text: 'Folder workspace check' },
          { itemId: 'f2', ordinal: 2, role: 'assistant', text: 'Folder looks healthy.' }
        ]
      },
      {
        record: emptyDevin,
        lastActivityAt: 1_775_000_060_000,
        lastSequence: 3,
        messages: []
      },
      {
        record: forgottenDevin,
        lastActivityAt: 1_775_000_070_000,
        lastSequence: 10,
        messages: [{ itemId: 'x1', ordinal: 1, role: 'user', text: 'Should never list' }],
        forgotten: true
      }
    ])

    const folderWorkspacePathsById = { 'folder:fw-1': folderPath }
    installChats([devinWt, devinFolder])

    const unscoped = projectStructuredAiVaultSessions(
      await scanAiVaultSessions({ ...roots, folderWorkspacePathsById }),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(unscoped.sessions.map((session) => session.structuredSession?.sessionId)).toEqual([
      devinWt.sessionId,
      devinFolder.sessionId
    ])
    const wtRow = unscoped.sessions[0]!
    expect(isTopoJournalSessionPath(wtRow.filePath)).toBe(true)
    expect(wtRow.title).toBe('Devin PR audit')
    expect(wtRow.messageCount).toBe(2)
    expect(wtRow.previewMessages.at(-1)?.text).toBe(
      'Found tab_not_found in retireStructuredAgentSessionTab.'
    )
    expect(wtRow.structuredSession).toEqual({
      sessionId: devinWt.sessionId,
      workspaceId: devinWt.location.workspaceId
    })

    // Safety boundaries: never leak agent-session-domain.db in handoff or allow file deletion.
    expect(canContinueAiVaultSessionInNewSession(wtRow, devinWt.location.workspaceId)).toBe(true)
    const continuation = prepareAiVaultSessionContinuation({
      session: wtRow,
      targetWorktreeId: devinWt.location.workspaceId,
      targetWorkspacePath: worktreePath
    })
    expect(continuation.source.transcriptPath).toBeNull()
    expect(
      validateAiVaultSessionDeleteTarget({
        agent: 'devin',
        filePath: wtRow.filePath,
        executionHostId: 'local'
      })
    ).toEqual({ allowed: false, agent: 'devin', reason: 'synthetic-path' })

    // Scoped worktree & folder scans each return only their matching chat.
    const worktreeScoped = await scanAiVaultSessions({
      ...roots,
      folderWorkspacePathsById,
      scopePaths: [worktreePath],
      scopeOnly: true
    })
    expect(worktreeScoped.sessions.map((session) => session.sessionId)).toEqual([
      'devin-native-wt-1'
    ])

    const folderScoped = await scanAiVaultSessions({
      ...roots,
      folderWorkspacePathsById,
      scopePaths: [folderPath],
      scopeOnly: true
    })
    expect(folderScoped.sessions.map((session) => session.sessionId)).toEqual([
      'devin-native-folder-1'
    ])

    // If a chat is forgotten after the scan, projection drops the stale journal row.
    installChats([devinFolder])
    const afterForget = projectStructuredAiVaultSessions(unscoped, OPENS_EVERY_STRUCTURED_CHAT)
    expect(afterForget.sessions.map((session) => session.structuredSession?.sessionId)).toEqual([
      devinFolder.sessionId
    ])
  })

  it('deduplicates against native Devin transcripts and prefers Topo journal over Cursor ACP metadata-only store.db', async () => {
    const roots = isolatedScanRoots(root)
    const worktreePath = join(root, 'repo-dedup')
    const nativeDevinId = 'devin-cli-transcript-1'
    const nativeDevin = makeRecord({
      sessionId: 'topo-devin-native',
      provider: 'devin',
      workspaceId: `repo-1::${worktreePath}`,
      launchDirectory: worktreePath,
      handle: acpHandle('devin', nativeDevinId)
    })
    const cursorAcpId = 'cursor-acp-chat-1'
    const cursorChat = makeRecord({
      sessionId: 'topo-cursor-acp',
      provider: 'cursor',
      workspaceId: `repo-1::${worktreePath}`,
      launchDirectory: worktreePath,
      conversationName: 'Cursor ACP journal',
      handle: acpHandle('cursor', cursorAcpId)
    })

    // Write a native Devin JSON transcript that covers nativeDevinId.
    await mkdir(roots.devinTranscriptsDir, { recursive: true })
    await writeFile(
      join(roots.devinTranscriptsDir, `${nativeDevinId}.json`),
      JSON.stringify({
        session_id: nativeDevinId,
        cwd: worktreePath,
        messages: [
          { role: 'user', content: 'Hello from native Devin CLI' },
          { role: 'assistant', content: 'Hi from native transcript' }
        ]
      })
    )

    // Write a metadata-only Cursor ACP store.db alongside the Topo journal chat.
    const cursorStoreDir = join(roots.cursorProjectsDir, 'acp-sessions', cursorAcpId)
    await mkdir(cursorStoreDir, { recursive: true })
    const cursorDb = new Database(join(cursorStoreDir, 'store.db'))
    cursorDb.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
    cursorDb
      .prepare('INSERT INTO meta(key, value) VALUES (?, ?)')
      .run(
        '0',
        Buffer.from(
          JSON.stringify({ agentId: cursorAcpId, name: 'Cursor ACP', createdAt: 1_775_000_010_000 })
        ).toString('hex')
      )
    cursorDb.close()

    seedJournalDb(roots.topoJournalDbPath, [
      {
        record: nativeDevin,
        lastActivityAt: 1_775_000_020_000,
        lastSequence: 10,
        messages: [{ itemId: 'n1', ordinal: 1, role: 'user', text: 'Hello from native Devin CLI' }]
      },
      {
        record: cursorChat,
        lastActivityAt: 1_775_000_030_000,
        lastSequence: 14,
        messages: [
          { itemId: 'c1', ordinal: 1, role: 'user', text: 'Inspect ACP store' },
          { itemId: 'c2', ordinal: 2, role: 'assistant', text: 'Journal text is searchable.' }
        ]
      }
    ])

    installChats([nativeDevin, cursorChat])
    const projected = projectStructuredAiVaultSessions(
      await scanAiVaultSessions(roots),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(projected.sessions).toHaveLength(2)
    const devinRow = projected.sessions.find((session) => session.agent === 'devin')
    const cursorRow = projected.sessions.find((session) => session.agent === 'cursor')
    expect(isTopoJournalSessionPath(devinRow?.filePath ?? '')).toBe(false)
    expect(isTopoJournalSessionPath(cursorRow?.filePath ?? '')).toBe(true)
    expect(cursorRow?.messageCount).toBe(2)
  })

  it('indexes tabless Devin ACP chats in full-text search, updates on new turns, and removes deleted chats', async () => {
    const roots = isolatedScanRoots(root)
    const worktreePath = join(root, 'repo-search')
    const devinChat = makeRecord({
      sessionId: '832199e5-dead-4eef-b001-000000000099',
      provider: 'devin',
      workspaceId: `repo-1::${worktreePath}`,
      launchDirectory: worktreePath,
      conversationName: 'Devin search chat',
      handle: acpHandle('devin', 'devin-search-native-1')
    })
    const siblingDevinChat = makeRecord({
      sessionId: '832199e5-dead-4eef-b001-000000000100',
      provider: 'devin',
      workspaceId: `repo-1::${worktreePath}`,
      launchDirectory: worktreePath,
      conversationName: 'Devin sibling chat',
      handle: acpHandle('devin', 'devin-search-native-2')
    })

    seedJournalDb(roots.topoJournalDbPath, [
      {
        record: devinChat,
        lastActivityAt: 1_775_000_100_000,
        lastSequence: 20,
        messages: [
          { itemId: 's1', ordinal: 1, role: 'user', text: 'Investigate quasarflux anomaly' },
          {
            itemId: 's2',
            ordinal: 2,
            role: 'assistant',
            text: 'Root cause traced to ',
            tailText: 'heliopause synchronization.'
          }
        ]
      },
      {
        record: siblingDevinChat,
        lastActivityAt: 1_775_000_090_000,
        lastSequence: 10,
        messages: [{ itemId: 'k1', ordinal: 1, role: 'user', text: 'Keep container nonempty' }]
      }
    ])

    const indexDbPath = join(root, 'search-index.sqlite')
    const searchStore = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(searchStore)
    try {
      await runSessionSearchPass({
        store: searchStore,
        roots,
        full: true,
        recentPerAgent: Number.POSITIVE_INFINITY,
        listings: new SessionSearchDirectoryListings()
      })
      // A recent pass leaves the older chat undiscovered; that must not degrade the journal root.
      const recentPass = await runSessionSearchPass({
        store: searchStore,
        roots,
        full: false,
        recentPerAgent: 1,
        listings: new SessionSearchDirectoryListings()
      })
      expect(recentPass.degradedRoots).toEqual([])

      const toResponse = (
        raw: ReturnType<SessionSearchEngine['search']>
      ): AiVaultSearchResponse => ({
        kind: 'results',
        hits: raw.hits.map(
          ({
            filePath,
            codexHome,
            source,
            evidence,
            resumeCommand,
            duplicateCount: _duplicateCount,
            ...hit
          }) => ({
            ...hit,
            source: {
              presence: source,
              filePath,
              ...(codexHome === null ? {} : { codexHome })
            },
            evidence:
              evidence === null
                ? null
                : {
                    snippet: evidence.snippet,
                    role: evidence.role,
                    timestamp: evidence.timestamp
                  },
            ...(source === 'present' ? { resumeCommand } : {})
          })
        ),
        page: raw.page,
        generation: raw.generation,
        truncated: { ...raw.truncated, freshness: false },
        durationMs: raw.durationMs
      })

      installChats([devinChat, siblingDevinChat])
      const readDb = new Database(indexDbPath, { readonly: true })
      try {
        const raw = new SessionSearchEngine(readDb).search({ query: 'heliopause' })
        expect(raw.hits.map((hit) => hit.sessionId)).toEqual(['devin-search-native-1'])
        expect(raw.hits[0]?.messageCount).toBe(2)

        const response = toResponse(raw)
        const ipcProjected = projectStructuredAiVaultSearchResponse(
          response,
          OPENS_EVERY_STRUCTURED_CHAT,
          'ipc'
        )
        expect(ipcProjected.kind).toBe('results')
        if (ipcProjected.kind === 'results') {
          expect(ipcProjected.hits).toHaveLength(1)
          expect(ipcProjected.hits[0]?.structuredSession).toEqual({
            sessionId: devinChat.sessionId,
            workspaceId: devinChat.location.workspaceId
          })
          expect(ipcProjected.hits[0]?.resumeCommand).toBeUndefined()
        }

        const relayProjected = projectStructuredAiVaultSearchResponse(
          response,
          OPENS_EVERY_STRUCTURED_CHAT,
          'relay'
        )
        expect(relayProjected.kind).toBe('results')
        if (relayProjected.kind === 'results') {
          expect(relayProjected.hits[0]?.structuredSession?.sessionId).toBe(devinChat.sessionId)
          expect(relayProjected.hits[0]?.source.filePath).toBeUndefined()
        }
      } finally {
        readDb.close()
      }

      // Append a new turn and bump last_sequence: search re-indexes the updated chat.
      const db = new Database(roots.topoJournalDbPath)
      try {
        db.prepare(
          `UPDATE journal_chat_state SET last_sequence = 25, last_activity_at = 1775000200000
           WHERE session_id = ?`
        ).run(devinChat.sessionId)
        db.prepare(
          `INSERT INTO journal_items(
             session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
             owner_fence, hidden, root, kind, message_role, payload_json
           ) VALUES (?, 'epoch-1', 's3', 3, 1, 25, 0, 1, 0, 1, 'message', 'assistant', ?)`
        ).run(
          devinChat.sessionId,
          JSON.stringify({
            itemId: 's3',
            revision: 1,
            sequence: 25,
            observedAt: 1_775_000_200_000,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'Verified magnetosphere fix.' }]
            }
          })
        )
      } finally {
        db.close()
      }

      await runSessionSearchPass({
        store: searchStore,
        roots,
        full: true,
        recentPerAgent: Number.POSITIVE_INFINITY,
        listings: new SessionSearchDirectoryListings()
      })

      const afterUpdateDb = new Database(indexDbPath, { readonly: true })
      try {
        const updatedRaw = new SessionSearchEngine(afterUpdateDb).search({
          query: 'magnetosphere'
        })
        expect(updatedRaw.hits.map((hit) => hit.sessionId)).toEqual(['devin-search-native-1'])
        expect(updatedRaw.hits[0]?.messageCount).toBe(3)

        // Even before the next search sweep, forgetting the chat hides its stale search hit immediately.
        installChats([siblingDevinChat])
        const droppedProjected = projectStructuredAiVaultSearchResponse(
          toResponse(updatedRaw),
          OPENS_EVERY_STRUCTURED_CHAT,
          'ipc'
        )
        expect(droppedProjected.kind === 'results' ? droppedProjected.hits : null).toEqual([])
      } finally {
        afterUpdateDb.close()
      }

      // Delete the chat from the journal DB: full sweep retires it from the search index.
      const deleteDb = new Database(roots.topoJournalDbPath)
      try {
        deleteDb
          .prepare('DELETE FROM agent_session_records WHERE session_id = ?')
          .run(devinChat.sessionId)
      } finally {
        deleteDb.close()
      }

      await runSessionSearchPass({
        store: searchStore,
        roots,
        full: true,
        recentPerAgent: Number.POSITIVE_INFINITY,
        listings: new SessionSearchDirectoryListings()
      })

      const afterDeleteDb = new Database(indexDbPath, { readonly: true })
      try {
        expect(new SessionSearchEngine(afterDeleteDb).search({ query: 'heliopause' }).hits).toEqual(
          []
        )
      } finally {
        afterDeleteDb.close()
      }
      // Delete the remaining final chat too: an empty journal DB still retires the last FTS row.
      const deleteFinalDb = new Database(roots.topoJournalDbPath)
      try {
        deleteFinalDb
          .prepare('DELETE FROM agent_session_records WHERE session_id = ?')
          .run(siblingDevinChat.sessionId)
      } finally {
        deleteFinalDb.close()
      }

      await runSessionSearchPass({
        store: searchStore,
        roots,
        full: true,
        recentPerAgent: Number.POSITIVE_INFINITY,
        listings: new SessionSearchDirectoryListings()
      })

      const afterFinalDeleteDb = new Database(indexDbPath, { readonly: true })
      try {
        expect(
          new SessionSearchEngine(afterFinalDeleteDb).search({ query: 'nonempty' }).hits
        ).toEqual([])
      } finally {
        afterFinalDeleteDb.close()
      }
    } finally {
      searchStore.close()
    }
  })

  it('repairs previously indexed zero-count journal rows on reopen without changing mtime', async () => {
    const roots = isolatedScanRoots(root)
    const devinChat = makeRecord({
      sessionId: 'topo-repair-devin',
      provider: 'devin',
      workspaceId: `repo-repair::${join(root, 'ws-repair')}`,
      launchDirectory: join(root, 'ws-repair'),
      handle: acpHandle('devin', 'devin-repair-native-1')
    })
    seedJournalDb(roots.topoJournalDbPath, [
      {
        record: devinChat,
        lastActivityAt: 1_775_000_500_000,
        lastSequence: 12,
        messages: [
          { itemId: 'r1', ordinal: 1, role: 'user', text: 'Repair zerocount beacon' },
          { itemId: 'r2', ordinal: 2, role: 'assistant', text: 'Reindexed with real count.' }
        ]
      }
    ])

    const indexDbPath = join(root, 'search-index-repair.sqlite')
    const initialStore = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(initialStore)
    try {
      await runSessionSearchPass({
        store: initialStore,
        roots,
        full: true,
        recentPerAgent: Number.POSITIVE_INFINITY,
        listings: new SessionSearchDirectoryListings()
      })
    } finally {
      initialStore.close()
    }

    // Simulate a pre-fix index where message_count was stored as 0 and the repair marker has not run.
    const tamperDb = new Database(indexDbPath)
    try {
      tamperDb
        .prepare("UPDATE sessions SET message_count = 0 WHERE session_id = 'devin-repair-native-1'")
        .run()
      tamperDb
        .prepare("DELETE FROM meta WHERE key = 'topo_journal_message_count_files_version'")
        .run()
    } finally {
      tamperDb.close()
    }

    const reopenedStore = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(reopenedStore)
    try {
      await runSessionSearchPass({
        store: reopenedStore,
        roots,
        full: true,
        recentPerAgent: Number.POSITIVE_INFINITY,
        listings: new SessionSearchDirectoryListings()
      })
      const readDb = new Database(indexDbPath, { readonly: true })
      try {
        const repaired = new SessionSearchEngine(readDb).search({ query: 'zerocount' })
        expect(repaired.hits).toHaveLength(1)
        expect(repaired.hits[0]?.messageCount).toBe(2)
      } finally {
        readDb.close()
      }
    } finally {
      reopenedStore.close()
    }
  })

  it('suppresses unowned and unprojected Topo journal hits before relay redaction strips filePath', async () => {
    const dbPath = '/tmp/agent-sessions.sqlite'
    const journalPath = `${dbPath}#topo-journal:topo-mobile-deleted`
    const nativePath = '/tmp/.claude/projects/ws/native-1.jsonl'
    const rawResponse: AiVaultSearchResponse = {
      kind: 'results',
      hits: [
        {
          agent: 'devin',
          sessionId: 'topo-mobile-deleted',
          title: 'Deleted journal chat',
          cwd: '/tmp/ws',
          branch: null,
          updatedAt: '2026-11-30T00:01:00.000Z',
          messageCount: 2,
          score: 1,
          source: { presence: 'present', filePath: journalPath },
          evidence: { snippet: 'secret deleted snippet', role: 'user', timestamp: null },
          resumeCommand: ''
        },
        {
          agent: 'claude',
          sessionId: 'native-1',
          title: 'Regular native chat',
          cwd: '/tmp/ws',
          branch: null,
          updatedAt: '2026-11-30T00:01:00.000Z',
          messageCount: 4,
          score: 0.9,
          source: { presence: 'present', filePath: nativePath },
          evidence: { snippet: 'regular native snippet', role: 'user', timestamp: null },
          resumeCommand: 'claude --resume native-1'
        }
      ],
      page: { cursor: null, hasMore: false },
      generation: 1,
      truncated: { candidates: false, snippets: 0, query: false, freshness: false },
      durationMs: 1
    }

    setSessionSearchService({
      search: async () => rawResponse,
      status: async () => {
        throw new Error('unused')
      },
      reconcile: async () => undefined
    })
    try {
      installChats([])
      const unredacted = searchSessionService({ query: 'snippet' }, 'relay', undefined, {
        redact: false
      })
      const mobileProjected = await searchWithStructuredOwners(() => unredacted, {
        query: 'snippet',
        transport: 'relay',
        opensChat: OPENS_EVERY_STRUCTURED_CHAT
      })
      expect(mobileProjected.kind).toBe('results')
      if (mobileProjected.kind === 'results') {
        expect(mobileProjected.hits.map((hit) => hit.sessionId)).toEqual(['native-1'])
        expect(mobileProjected.hits[0]?.source.filePath).toBeUndefined()
        expect(mobileProjected.hits[0]?.resumeCommand).toBeUndefined()
      }

      // When ownership host installation fails or a client skips projection, journal hits stay hidden.
      const hostFailed = await searchWithStructuredOwners(
        () => searchSessionService({ query: 'snippet' }, 'relay', undefined, { redact: false }),
        {
          query: 'snippet',
          ensureHost: async () => {
            throw new Error('host unavailable')
          },
          transport: 'relay',
          opensChat: OPENS_EVERY_STRUCTURED_CHAT
        }
      )
      expect(hostFailed.kind).toBe('results')
      if (hostFailed.kind === 'results') {
        expect(hostFailed.hits.map((hit) => hit.sessionId)).toEqual(['native-1'])
        expect(hostFailed.hits[0]?.source.filePath).toBeUndefined()
      }

      const unprojected = finalizeUnprojectedSearchResponse(rawResponse, 'relay')
      expect(unprojected.kind).toBe('results')
      if (unprojected.kind === 'results') {
        expect(unprojected.hits.map((hit) => hit.sessionId)).toEqual(['native-1'])
        expect(unprojected.hits[0]?.source.filePath).toBeUndefined()
      }
    } finally {
      setSessionSearchService(null)
    }
  })
})
