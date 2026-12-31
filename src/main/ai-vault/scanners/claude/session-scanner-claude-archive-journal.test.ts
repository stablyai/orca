import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../scanners/orca-journal/session-scanner-orca-journal-worker', async (importOriginal) =>
  (
    await import('../../scanners/orca-journal/session-scanner-orca-journal-worker.test-fixture')
  ).realOrcaJournalWorker(await importOriginal())
)

import { disposeRealOrcaJournalWorker } from '../../scanners/orca-journal/session-scanner-orca-journal-worker.test-fixture'
import {
  makeRecord,
  seedJournalDb
} from '../../scanners/orca-journal/session-scanner-orca-journal-seed.test-fixture'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'
import { archivedClaudeJournalSessions } from './session-scanner-claude-archive'
import { claudeProjectBuckets } from './claude-project-dir-encoding'

describe('Claude archives with an Orca journal row', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-claude-archive-journal-'))
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
  })
  afterEach(async () => {
    await disposeRealOrcaJournalWorker()
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    await rm(root, { recursive: true, force: true })
  })
  afterAll(async () => {
    await disposeRealOrcaJournalWorker()
  })

  const id = 'a64d2cab-6f5a-491d-ab1a-72fec74064ae'
  const cwd = '/work/project'
  const ownBucket = '-work-project'

  async function writeCopy(bucket: string, archived: boolean): Promise<void> {
    const transcript = join(root, bucket, `${id}.jsonl`)
    const writtenAt = new Date('2026-01-01T00:00:00.000Z')
    await writeJsonlFile(transcript, [
      {
        type: 'user',
        sessionId: id,
        cwd,
        timestamp: writtenAt.toISOString(),
        message: { role: 'user', content: 'A prompt' }
      }
    ])
    await utimes(transcript, writtenAt, writtenAt)
    if (archived) {
      await mkdir(join(root, bucket, id))
      await writeFile(
        join(root, bucket, id, 'archived.json'),
        JSON.stringify({ archived: true, at: '2026-01-01T02:00:00.000Z' })
      )
    }
  }

  it('keeps saved Claude turns until the native transcript has its own turns', async () => {
    const roots = isolatedScanRoots(root)
    const path = join(roots.claudeProjectsDir, ownBucket, `${id}.jsonl`)
    const record = makeRecord({
      sessionId: 'chat',
      provider: 'claude',
      workspaceId: `repo::${cwd}`,
      launchDirectory: cwd,
      handle: { transport: 'claude-sdk', agent: 'claude', nativeId: id }
    })
    seedJournalDb(roots.orcaJournalDbPath, [
      {
        record,
        lastActivityAt: 1_775_000_020_000,
        lastSequence: 10,
        messages: [{ itemId: 'm1', ordinal: 1, role: 'user', text: 'Saved turn' }]
      }
    ])
    const title = { type: 'custom-title', sessionId: id, customTitle: 'Renamed' }
    await writeJsonlFile(path, [title])
    expect((await scanAiVaultSessions(roots)).sessions).toMatchObject([
      { title: 'Renamed', messageCount: 1, previewMessages: [{ text: 'Saved turn' }] }
    ])
    await writeJsonlFile(path, [
      title,
      {
        type: 'user',
        sessionId: id,
        cwd,
        message: { role: 'user', content: 'Native turn' }
      }
    ])
    expect((await scanAiVaultSessions(roots)).sessions).toMatchObject([
      { filePath: path, messageCount: 1, previewMessages: [{ text: 'Native turn' }] }
    ])
  })

  it.each([
    { name: 'archived in its own bucket', copies: { [`first/${ownBucket}`]: true }, listed: false },
    { name: 'archived in a moved bucket', copies: { 'first/moved': true }, listed: false },
    {
      name: 'archived in every bucket',
      copies: { [`first/${ownBucket}`]: true, 'second/moved': true },
      listed: false
    },
    {
      name: 'live in another bucket',
      copies: { [`first/${ownBucket}`]: true, 'first/z-live': false },
      listed: true
    },
    {
      name: 'live in a later root',
      copies: { [`first/${ownBucket}`]: true, 'second/z-live': false },
      listed: true
    }
  ])('lists a Journal chat in a full scan only with a live copy: $name', async (testCase) => {
    const roots = isolatedScanRoots(root)
    for (const [bucket, archived] of Object.entries(testCase.copies)) {
      await writeCopy(bucket, archived)
    }
    // A newer chat takes each root's one recency slot, so only the journal row can show an older live copy.
    for (const [rootDir, newerId] of [
      ['first', 'd3129807-c843-41ad-8c05-bcf22267da66'],
      ['second', '0b8f3a51-2f0e-4c57-9a43-6d1e7c5b9f20']
    ]) {
      await writeJsonlFile(join(root, rootDir, '-work-other', `${newerId}.jsonl`), [
        {
          type: 'user',
          sessionId: newerId,
          cwd: '/work/other',
          timestamp: '2026-01-02T00:00:00.000Z',
          message: { role: 'user', content: 'Newer chat' }
        }
      ])
    }
    seedJournalDb(roots.orcaJournalDbPath, [
      {
        record: makeRecord({
          sessionId: 'chat',
          provider: 'claude',
          workspaceId: `workspace-1::${cwd}`,
          workspaceKind: 'folder',
          launchDirectory: cwd,
          handle: { transport: 'claude-sdk', agent: 'claude', nativeId: id }
        }),
        lastActivityAt: Date.parse('2026-01-01T00:00:00.000Z'),
        lastSequence: 3,
        messages: [{ itemId: 'r1', ordinal: 1, role: 'user', text: 'Journal chat' }]
      }
    ])
    const { sessions } = await scanAiVaultSessions({
      ...roots,
      claudeProjectsDir: join(root, 'first'),
      claudeProfileProjectsDirs: [join(root, 'second')],
      wslHomeDirs: [],
      limit: 5,
      limitPerAgent: 1,
      scopePaths: [cwd]
    })
    const titles = sessions.map((session) => session.title).sort()
    expect(titles).toEqual([
      ...(testCase.listed ? ['Journal chat'] : []),
      'Newer chat',
      'Newer chat'
    ])
  })

  it("checks a scope-only scan's Journal chat in its own bucket of every root", async () => {
    const roots = [join(root, 'first'), join(root, 'second')]
    const archivedIds = () => archivedClaudeJournalSessions([{ nativeId: id, cwd }], roots)
    await writeCopy(`first/${ownBucket}`, true)
    expect(await archivedIds()).toEqual(new Set([id]))
    await writeCopy(`second/${ownBucket}`, false)
    expect(await archivedIds()).toEqual(new Set())
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps a Journal chat visible when its bucket in another root is unreadable',
    async () => {
      const unreadableBucket = join(root, 'second', ownBucket)
      await writeCopy(`first/${ownBucket}`, true)
      await mkdir(unreadableBucket, { recursive: true })
      await chmod(unreadableBucket, 0)
      try {
        const roots = [join(root, 'first'), join(root, 'second')]
        expect(await archivedClaudeJournalSessions([{ nativeId: id, cwd }], roots)).toEqual(
          new Set()
        )
      } finally {
        await chmod(unreadableBucket, 0o700)
      }
    }
  )

  it.each([
    ['all sessions', false],
    ['project sessions', false],
    ['all sessions', true],
    ['project sessions', true]
  ])(
    'keeps an archived Claude chat out of the %s scan when its journal row survives (long cwd: %s)',
    async (scope, longCwd) => {
      const roots = isolatedScanRoots(root)
      // Claude truncates a long encoded cwd and appends a hash, so the lookup must cover that bucket.
      const cwd = longCwd ? join(root, 'p'.repeat(240)) : join(root, 'project')
      const buckets = [...claudeProjectBuckets(cwd)]
      // The hashed name is the one Claude actually writes once the encoded cwd passes 200 characters.
      const bucketName = (longCwd ? buckets.at(-1) : buckets[0])!
      const bucket = join(roots.claudeProjectsDir, bucketName)
      const archivedId = 'd3129807-c843-41ad-8c05-bcf22267da66'
      const activeId = 'a64d2cab-6f5a-491d-ab1a-72fec74064ae'
      const transcript = join(bucket, `${archivedId}.jsonl`)
      const activeTranscript = join(bucket, `${activeId}.jsonl`)
      const marker = join(bucket, archivedId, 'archived.json')
      const initialTime = '2026-01-01T00:00:00.000Z'
      const archivedAt = '2026-01-01T01:00:00.000Z'
      const userTurn = {
        type: 'user',
        sessionId: archivedId,
        cwd,
        timestamp: initialTime,
        message: { role: 'user', content: 'Archived conversation' }
      }
      await writeJsonlFile(transcript, [userTurn])
      await writeJsonlFile(activeTranscript, [
        {
          ...userTurn,
          sessionId: activeId,
          message: { role: 'user', content: 'Active conversation' }
        }
      ])
      await utimes(activeTranscript, new Date(initialTime), new Date(initialTime))
      await utimes(transcript, new Date(archivedAt), new Date(archivedAt))
      await mkdir(join(bucket, archivedId), { recursive: true })
      await writeFile(marker, JSON.stringify({ archived: true, at: archivedAt, by: 'sdk' }))

      const record = (sessionId: string, nativeId: string) =>
        makeRecord({
          sessionId,
          provider: 'claude',
          workspaceId: `workspace-1::${cwd}`,
          workspaceKind: 'folder',
          launchDirectory: cwd,
          handle: { transport: 'claude-sdk', agent: 'claude', nativeId }
        })
      seedJournalDb(roots.orcaJournalDbPath, [
        {
          record: record('chat-archived', archivedId),
          lastActivityAt: Date.parse(archivedAt),
          lastSequence: 5,
          messages: [{ itemId: 'a1', ordinal: 1, role: 'user', text: 'Archived conversation' }]
        },
        {
          record: record('chat-active', activeId),
          lastActivityAt: Date.parse(initialTime),
          lastSequence: 6,
          messages: [{ itemId: 'b1', ordinal: 1, role: 'user', text: 'Active conversation' }]
        }
      ])

      const list = async () => {
        const { sessions } = await scanAiVaultSessions({
          ...roots,
          claudeProfileProjectsDirs: [],
          wslHomeDirs: [],
          limit: 5,
          limitPerAgent: 5,
          ...(scope === 'project sessions' ? { scopePaths: [cwd], scopeOnly: true } : {})
        })
        return [...new Set(sessions.map((session) => session.title))].sort()
      }

      expect(await list()).toEqual(['Active conversation'])
      // Unarchiving restores the same chat through the journal row it already had.
      await writeFile(marker, JSON.stringify({ archived: false, at: archivedAt, by: 'sdk' }))
      expect(await list()).toEqual(['Active conversation', 'Archived conversation'])
    }
  )
})
