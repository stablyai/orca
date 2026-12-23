import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./session-scanner-orca-journal-worker', async (importOriginal) =>
  (await import('./session-scanner-orca-journal-worker.test-fixture')).realOrcaJournalWorker(
    await importOriginal()
  )
)
vi.mock('../opencode/reader-transport/session-scanner-opencode-sqlite-shared-client', async () => {
  const { OpenCodeSqliteWorkerClient } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
  const { handleOpenCodeSqliteRequest } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const client = new OpenCodeSqliteWorkerClient({
    workerFactory: inProcessWorker(handleOpenCodeSqliteRequest).factory
  })
  return { getNativeOpenCodeSqliteClient: async () => client }
})
import { disposeRealOrcaJournalWorker } from './session-scanner-orca-journal-worker.test-fixture'
import { prepareAiVaultSessionContinuation } from '../../../../shared/ai-vault/resume/ai-vault-session-continuation'
import { aiVaultSessionLogFilePath } from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { isOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import Database from '../../../sqlite/sync-database'
import { antigravitySessionSlotRoots } from '../../../antigravity/antigravity-session-slot-lookup'
import { antigravitySessionSlotDir } from '../../../antigravity/antigravity-session-store'
import { closeCachedAntigravitySummaryDb } from '../antigravity/session-scanner-antigravity-summaries-db-cache'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { SessionSearchDirectoryListings } from '../../../ai-vault-search/discovery/session-search-directory-listings'
import { registerSessionSearchIndexConsumer } from '../../../ai-vault-search/indexing/session-search-index-consumer'
import { runSessionSearchPass } from '../../../ai-vault-search/indexing/session-search-pass'
import { SessionSearchEngine } from '../../../ai-vault-search/query/session-search-engine'
import { SessionSearchStore } from '../../../ai-vault-search/storage/session-search-store'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import {
  isolatedScanRoots,
  writeAntigravityTranscript
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'
import {
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../../structured-sessions/structured-session-ownership'
import { installChats } from '../../structured-sessions/structured-session-ownership.test-support'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import {
  acpHandle,
  makeRecord,
  seedJournalDb
} from './session-scanner-orca-journal-seed.test-fixture'

function antigravityChat(sessionId: string, workspacePath: string, nativeId: string) {
  return makeRecord({
    sessionId,
    provider: 'antigravity',
    workspaceId: `repo-1::${workspacePath}`,
    launchDirectory: workspacePath,
    conversationName: `Journal ${nativeId}`,
    handle: acpHandle('antigravity', nativeId)
  })
}

async function writeExternalTranscript(
  brainDir: string,
  conversationId: string,
  text: string,
  mtimeMs: number
): Promise<string> {
  const path = await writeAntigravityTranscript(brainDir, conversationId, [
    {
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: new Date(mtimeMs).toISOString(),
      content: `<USER_REQUEST>${text}</USER_REQUEST>`
    }
  ])
  await utimes(path, new Date(mtimeMs), new Date(mtimeMs))
  return path
}

describe('Orca journal discovery for isolated-slot Antigravity chats', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-journal-agy-slots-'))
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    setStructuredAgentSessionHost(null)
  })

  afterEach(async () => {
    closeCachedAntigravitySummaryDb()
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    setStructuredAgentSessionHost(null)
    await rm(root, { recursive: true, force: true })
  })

  afterAll(disposeRealOrcaJournalWorker)

  async function withSearchStore(
    name: string,
    run: (store: SessionSearchStore, indexDbPath: string) => Promise<void>
  ): Promise<void> {
    const indexDbPath = join(root, name)
    const store = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(store)
    try {
      await run(store, indexDbPath)
    } finally {
      store.close()
    }
  }

  function search(indexDbPath: string, query: string): { sessionId: string; filePath: string }[] {
    const db = new Database(indexDbPath, { readonly: true })
    try {
      return new SessionSearchEngine(db)
        .search({ query })
        .hits.map(({ sessionId, filePath }) => ({ sessionId, filePath }))
    } finally {
      db.close()
    }
  }

  it('lists and indexes isolated-slot Antigravity journal chats when external brain discovery hits limitPerAgent', async () => {
    const roots = isolatedScanRoots(root)
    const worktreePath = join(root, 'repo-agy-slot')
    const oldTime = 1_775_000_020_000
    await writeExternalTranscript(
      roots.antigravityBrainDir,
      'agy-cli-1',
      'Older external CLI conversation one',
      1_775_000_010_000
    )
    const legacyTranscript = await writeExternalTranscript(
      roots.antigravityBrainDir,
      'agy-cli-2',
      'Legacy canonical magnetar conversation',
      oldTime
    )
    const slotChat = antigravityChat(
      '832199e5-dead-4eef-b001-000000000201',
      worktreePath,
      'agy-slot-native-1'
    )
    const legacyChat = antigravityChat(
      '832199e5-dead-4eef-b001-000000000202',
      worktreePath,
      'agy-cli-2'
    )
    seedJournalDb(roots.orcaJournalDbPath, [
      {
        record: slotChat,
        lastActivityAt: 1_775_000_200_000,
        lastSequence: 12,
        messages: [
          { itemId: 'a1', ordinal: 1, role: 'user', text: 'Investigate aphelion slot discovery' },
          { itemId: 'a2', ordinal: 2, role: 'assistant', text: 'Found isolated slot transcript.' }
        ]
      },
      {
        record: legacyChat,
        lastActivityAt: oldTime,
        lastSequence: 6,
        messages: [
          { itemId: 'l1', ordinal: 1, role: 'user', text: 'Legacy canonical magnetar conversation' }
        ]
      }
    ])
    installChats([slotChat, legacyChat])

    // Two external files saturate limitPerAgent=2 so native Antigravity discovery is non-exhaustive.
    const listed = projectStructuredAiVaultSessions(
      await scanAiVaultSessions({ ...roots, limit: 2, limitPerAgent: 2 }),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(listed.sessions.map((session) => session.sessionId)).toEqual([
      'agy-slot-native-1',
      'agy-cli-2'
    ])
    expect(isOrcaJournalSessionPath(listed.sessions[0]!.filePath)).toBe(true)
    expect(listed.sessions[0]!.structuredSession).toEqual({
      sessionId: slotChat.sessionId,
      workspaceId: slotChat.location.workspaceId
    })
    expect(listed.sessions[1]!.filePath).toBe(legacyTranscript)

    await withSearchStore('search-index-agy-slot.sqlite', async (store, indexDbPath) => {
      await runSessionSearchPass({
        store,
        roots,
        full: false,
        recentPerAgent: 2,
        listings: new SessionSearchDirectoryListings()
      })
      expect(search(indexDbPath, 'aphelion').map((hit) => hit.sessionId)).toEqual([
        'agy-slot-native-1'
      ])
      expect(search(indexDbPath, 'magnetar').map((hit) => hit.filePath)).toEqual([legacyTranscript])
    })
  })

  it('keeps each Antigravity journal chat at its own mtime so older journal chats do not crowd out newer external transcripts', async () => {
    const roots = isolatedScanRoots(root)
    const worktreePath = join(root, 'repo-agy-recency')
    const baseTime = 1_775_000_000_000
    for (const offsetSec of [200, 190, 180, 170]) {
      await writeExternalTranscript(
        roots.antigravityBrainDir,
        `ext-${offsetSec}`,
        `External transcript ${offsetSec}`,
        baseTime + offsetSec * 1000
      )
    }
    const journalChats = [300, 100, 90, 80].map((offsetSec) => ({
      record: antigravityChat(
        `832199e5-dead-4eef-b001-000000000${offsetSec}`,
        worktreePath,
        `journal-${offsetSec}`
      ),
      lastActivityAt: baseTime + offsetSec * 1000,
      lastSequence: 10,
      messages: [
        { itemId: `m-${offsetSec}`, ordinal: 1, role: 'user' as const, text: `Turn ${offsetSec}` }
      ]
    }))
    seedJournalDb(roots.orcaJournalDbPath, journalChats)
    installChats(journalChats.map((chat) => chat.record))

    // Older journal chats must not inherit journal-300's recency and crowd ext-200 out of the slice.
    const listed = projectStructuredAiVaultSessions(
      await scanAiVaultSessions({ ...roots, limit: 2, limitPerAgent: 4 }),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(listed.sessions.map((session) => session.sessionId)).toEqual(['journal-300', 'ext-200'])
  })

  it('does not duplicate a pre-slot chat whose brain transcript is past the cap across full and recent passes', async () => {
    const roots = isolatedScanRoots(root)
    const baseTime = 1_775_000_000_000
    for (const offsetSec of [200, 190]) {
      await writeExternalTranscript(
        roots.antigravityBrainDir,
        `ext-${offsetSec}`,
        `External transcript ${offsetSec}`,
        baseTime + offsetSec * 1000
      )
    }
    const preSlotTranscript = await writeExternalTranscript(
      roots.antigravityBrainDir,
      'agy-pre-slot',
      'Pre-slot quasar conversation',
      baseTime + 10_000
    )
    const preSlotChat = antigravityChat(
      '832199e5-dead-4eef-b001-000000000401',
      join(root, 'repo-agy-pre-slot'),
      'agy-pre-slot'
    )
    seedJournalDb(roots.orcaJournalDbPath, [
      {
        record: preSlotChat,
        lastActivityAt: baseTime + 10_000,
        lastSequence: 4,
        messages: [{ itemId: 'p1', ordinal: 1, role: 'user', text: 'Pre-slot quasar conversation' }]
      }
    ])
    installChats([preSlotChat])

    await withSearchStore('search-index-agy-pre-slot.sqlite', async (store, indexDbPath) => {
      for (const full of [true, false, true, false]) {
        await runSessionSearchPass({
          store,
          roots,
          full,
          recentPerAgent: 2,
          listings: new SessionSearchDirectoryListings()
        })
        expect(search(indexDbPath, 'quasar')).toEqual([
          { sessionId: 'agy-pre-slot', filePath: preSlotTranscript }
        ])
      }
    })
  })

  it('keeps pre-/new isolated-slot Antigravity conversations discoverable, workspace-scoped, and searchable without duplicating active chats', async () => {
    const userData = join(root, 'ud')
    const cwd = join(root, 'bot')
    const chatId = '832199e5-dead-4eef-b001-000000006836'
    const t = 1_775_000_000_000
    await mkdir(cwd, { recursive: true })
    const roots = {
      ...isolatedScanRoots(root),
      antigravitySessionSlotsDirs: antigravitySessionSlotRoots(userData)
    }
    const slotDir = antigravitySessionSlotDir(userData, chatId)
    const brain = join(slotDir, 'brain')
    const before = await writeExternalTranscript(brain, 'conv-before', 'syzygy before', t + 10_000)
    const after = await writeExternalTranscript(brain, 'conv-after', 'apogee after', t + 20_000)
    const sdb = new Database(join(slotDir, 'conversation_summaries.db'))
    const uri = JSON.stringify([pathToFileURL(cwd).href])
    sdb.exec(
      "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL, title TEXT, parent_conversation_id TEXT NOT NULL DEFAULT '', last_modified_time DATETIME NOT NULL DEFAULT '')"
    )
    const ins = sdb.prepare(
      "INSERT INTO conversation_summaries VALUES (?, ?, ?, '', '2026-12-14T10:00:00Z')"
    )
    ins.run('conv-before', uri, 'Before /new')
    ins.run('conv-after', uri, 'After /new')
    sdb.close()
    const list = async (opts: Parameters<typeof scanAiVaultSessions>[0]) =>
      projectStructuredAiVaultSessions(
        await scanAiVaultSessions({ ...roots, ...opts }),
        OPENS_EVERY_STRUCTURED_CHAT
      )
    const seed = async (nativeId: string | null, text: string, seq: number) => {
      const base = antigravityChat(chatId, cwd, nativeId ?? 'conv-before')
      const record = nativeId ? base : { ...base, providerHandleChain: [] }
      await rm(roots.orcaJournalDbPath, { force: true })
      const msg = { itemId: `m${seq}`, ordinal: seq, role: 'user' as const, text }
      seedJournalDb(roots.orcaJournalDbPath, [
        { record, lastActivityAt: t + seq * 10_000, lastSequence: seq, messages: [msg] }
      ])
      if (!nativeId) {
        const jdb = new Database(roots.orcaJournalDbPath)
        jdb
          .prepare(
            "INSERT INTO journal_items(session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence, hidden, root, kind, context_clear, payload_json) VALUES (?, 'epoch-1', 'c1', 2, 1, 2, 0, 1, 0, 1, 'status', 1, '{}')"
          )
          .run(chatId)
        jdb.close()
      }
      installChats([record])
    }
    await seed(null, 'syzygy before', 1)
    const scoped = await list({ scopePaths: [cwd], scopeOnly: true })
    expect(scoped.sessions.map((s) => s.sessionId)).toEqual(['conv-after', 'conv-before'])
    expect(scoped.sessions[1]).toMatchObject({ title: 'Before /new', cwd, filePath: before })
    expect(scoped.sessions[1]?.structuredSession).toBeUndefined()
    await seed('conv-after', 'apogee after', 3)
    resetSessionParseCacheForTests()
    const listed = await list({ limit: 10, limitPerAgent: 10 })
    expect(listed.sessions.map((s) => s.sessionId)).toEqual(['conv-after', 'conv-before'])
    expect(listed.sessions[0]?.structuredSession?.sessionId).toBe(chatId)
    expect(listed.sessions[1]?.structuredSession).toBeUndefined()
    await withSearchStore('search-agy-slot.sqlite', async (store, db) => {
      const listings = new SessionSearchDirectoryListings()
      await runSessionSearchPass({ store, roots, full: true, recentPerAgent: 10, listings })
      expect(search(db, 'syzygy')).toEqual([{ sessionId: 'conv-before', filePath: before }])
      expect(search(db, 'apogee')).toEqual([{ sessionId: 'conv-after', filePath: after }])
    })
  })

  it('exposes native log, full hand-off, and top-level artifacts for active single-conversation isolated slots (STA-29631, STA-29632)', async () => {
    const userData = join(root, 'ud-active')
    const cwd = join(root, 'repo-active')
    const chatId = '832199e5-dead-4eef-b001-000000029632'
    const convId = 'conv-active-single'
    const quietTime = 1_750_000_000_000
    await mkdir(cwd, { recursive: true })
    const roots = {
      ...isolatedScanRoots(root),
      antigravitySessionSlotsDirs: antigravitySessionSlotRoots(userData, { userHome: root })
    }
    const slotDir = antigravitySessionSlotDir(userData, chatId)
    const brain = join(slotDir, 'brain')
    const convDir = join(brain, convId)
    const transcriptPath = await writeExternalTranscript(
      brain,
      convId,
      'Active isolated slot conversation',
      quietTime
    )
    const planPath = join(convDir, 'implementation_plan.md')
    await writeFile(join(convDir, '.hidden-meta'), 'ignore')
    await writeFile(planPath, '# Plan')
    const quietDate = new Date(quietTime)
    await utimes(join(convDir, '.system_generated', 'logs'), quietDate, quietDate)
    await utimes(convDir, quietDate, quietDate)
    await utimes(brain, quietDate, quietDate)

    const chat = antigravityChat(chatId, cwd, convId)
    seedJournalDb(roots.orcaJournalDbPath, [
      {
        record: chat,
        lastActivityAt: quietTime,
        lastSequence: 6,
        messages: [
          { itemId: 'm1', ordinal: 1, role: 'user', text: 'Active isolated slot conversation' }
        ]
      }
    ])
    installChats([chat])

    const scanProjected = async () =>
      projectStructuredAiVaultSessions(
        await scanAiVaultSessions({ ...roots, limit: 10, limitPerAgent: 10 }),
        OPENS_EVERY_STRUCTURED_CHAT
      )

    // Cold scan and warm cached rescan both emit the native JSONL and artifact path.
    for (const pass of ['cold', 'warm'] as const) {
      const listed = await scanProjected()
      expect(listed.sessions, pass).toHaveLength(1)
      const session = listed.sessions[0]!
      expect(session.filePath, pass).toBe(transcriptPath)
      expect(session.cwd, pass).toBe(cwd)
      expect(aiVaultSessionLogFilePath(session), pass).toBe(transcriptPath)
      expect(
        prepareAiVaultSessionContinuation({
          session,
          targetWorktreeId: chat.location.workspaceId,
          targetWorkspacePath: cwd
        }).source.transcriptPath,
        pass
      ).toBe(transcriptPath)
      expect(session.antigravityArtifactPath, pass).toBe(planPath)
    }

    // Live mutation: adding a lexicographically earlier artifact and removing all artifacts both invalidate cache.
    const alphaPath = join(convDir, 'alpha_notes.md')
    await writeFile(alphaPath, '# Alpha')
    const afterAdd = await scanProjected()
    expect(afterAdd.sessions[0]?.antigravityArtifactPath).toBe(alphaPath)

    await rm(alphaPath)
    await rm(planPath)
    const afterRemove = await scanProjected()
    expect(afterRemove.sessions[0]?.antigravityArtifactPath).toBeUndefined()
  })

  it('matches Antigravity journal coverage by exact conversation ID rather than transcript filename substrings (STA-29630)', async () => {
    const roots = isolatedScanRoots(root)
    const cwd = join(root, 'repo-exact-id')
    const t = 1_750_000_000_000
    await writeExternalTranscript(roots.antigravityBrainDir, 'real-native-conv', 'Native turn', t)
    const substringIdChat = antigravityChat(
      '832199e5-dead-4eef-b001-000000029630',
      cwd,
      'transcript'
    )
    seedJournalDb(roots.orcaJournalDbPath, [
      {
        record: substringIdChat,
        lastActivityAt: t + 10_000,
        lastSequence: 4,
        messages: [{ itemId: 'm1', ordinal: 1, role: 'user', text: 'Journal-only turn' }]
      }
    ])
    installChats([substringIdChat])

    const listed = projectStructuredAiVaultSessions(
      await scanAiVaultSessions({ ...roots, limit: 10, limitPerAgent: 10 }),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(listed.sessions.map((session) => session.sessionId)).toEqual([
      'transcript',
      'real-native-conv'
    ])
  })

  it('retains the journal row in a capped scan when an active slot has only an empty chunks directory', async () => {
    const userData = join(root, 'ud-empty-chunks')
    const cwd = join(root, 'repo-empty-chunks')
    const chatId = '832199e5-dead-4eef-b001-000000029639'
    const convId = 'conv-empty-chunks'
    const t = 1_750_000_000_000
    await mkdir(cwd, { recursive: true })
    const roots = {
      ...isolatedScanRoots(root),
      antigravitySessionSlotsDirs: antigravitySessionSlotRoots(userData, { userHome: root })
    }
    await writeExternalTranscript(roots.antigravityBrainDir, 'ext-cap-1', 'External 1', t)
    await writeExternalTranscript(roots.antigravityBrainDir, 'ext-cap-2', 'External 2', t + 1_000)
    await mkdir(
      join(
        antigravitySessionSlotDir(userData, chatId),
        'brain',
        convId,
        '.system_generated',
        'logs',
        'chunks'
      ),
      { recursive: true }
    )
    const chat = antigravityChat(chatId, cwd, convId)
    seedJournalDb(roots.orcaJournalDbPath, [
      {
        record: chat,
        lastActivityAt: t + 10_000,
        lastSequence: 4,
        messages: [{ itemId: 'm1', ordinal: 1, role: 'user', text: 'Active empty chunks chat' }]
      }
    ])
    installChats([chat])

    const listed = projectStructuredAiVaultSessions(
      await scanAiVaultSessions({ ...roots, limit: 2, limitPerAgent: 2 }),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(listed.sessions.map((session) => session.sessionId)).toEqual([convId, 'ext-cap-2'])
    expect(isOrcaJournalSessionPath(listed.sessions[0]!.filePath)).toBe(true)
  })

  it('scopes task-folder Antigravity slot and journal chats to taskFolderRoot instead of the parent project path', async () => {
    const userData = join(root, 'ud-task-folder')
    const parentProjectDir = join(root, 'projects', 'mono')
    const taskFolderRoot = join(root, 'workspaces', 'reconstruct')
    const workspaceId = `folder-1::${parentProjectDir}::workspace:8c33532b-7de2-4dfb-90b4-29a50369a210`
    const agyChatId = '832199e5-dead-4eef-b001-000000090001'
    const devinChatId = '832199e5-dead-4eef-b001-000000090002'
    const convId = 'conv-task-folder-slot'
    const t = 1_750_000_000_000
    await mkdir(parentProjectDir, { recursive: true })
    await mkdir(taskFolderRoot, { recursive: true })
    const roots = {
      ...isolatedScanRoots(root),
      antigravitySessionSlotsDirs: antigravitySessionSlotRoots(userData, { userHome: root }),
      taskFolderRootsByWorkspaceId: { [workspaceId]: taskFolderRoot }
    }
    const slotBrain = join(antigravitySessionSlotDir(userData, agyChatId), 'brain')
    await writeExternalTranscript(slotBrain, convId, 'Explain workspace hierarchy', t)

    // Production multi-repo task-folder records omit launchDirectory and carry the parent path in workspaceId.
    const agyChat = makeRecord({
      sessionId: agyChatId,
      provider: 'antigravity',
      workspaceId,
      conversationName: 'Explain workspace hierarchy',
      handle: acpHandle('antigravity', convId)
    })
    const devinChat = makeRecord({
      sessionId: devinChatId,
      provider: 'devin',
      workspaceId,
      conversationName: 'Task folder journal chat',
      handle: acpHandle('devin', 'devin-task-folder-1')
    })
    seedJournalDb(roots.orcaJournalDbPath, [
      {
        record: agyChat,
        lastActivityAt: t + 2_000,
        lastSequence: 6,
        messages: [{ itemId: 'a1', ordinal: 1, role: 'user', text: 'Explain workspace hierarchy' }]
      },
      {
        record: devinChat,
        lastActivityAt: t + 1_000,
        lastSequence: 4,
        messages: [{ itemId: 'd1', ordinal: 1, role: 'user', text: 'Task folder journal chat' }]
      }
    ])
    installChats([agyChat, devinChat])

    const scopedToTaskFolder = projectStructuredAiVaultSessions(
      await scanAiVaultSessions({
        ...roots,
        scopePaths: [taskFolderRoot],
        scopeOnly: true
      }),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(
      scopedToTaskFolder.sessions.map((session) => ({
        sessionId: session.sessionId,
        cwd: session.cwd
      }))
    ).toEqual([
      { sessionId: convId, cwd: taskFolderRoot },
      { sessionId: 'devin-task-folder-1', cwd: taskFolderRoot }
    ])

    const scopedToParentProject = projectStructuredAiVaultSessions(
      await scanAiVaultSessions({
        ...roots,
        scopePaths: [parentProjectDir],
        scopeOnly: true
      }),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(scopedToParentProject.sessions).toEqual([])
  })
})
