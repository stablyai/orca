import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./session-scanner-orca-journal-worker', async (importOriginal) =>
  (await import('./session-scanner-orca-journal-worker.test-fixture')).realOrcaJournalWorker(
    await importOriginal()
  )
)
import { disposeRealOrcaJournalWorker } from './session-scanner-orca-journal-worker.test-fixture'
import { isOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import Database from '../../../sqlite/sync-database'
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
})
