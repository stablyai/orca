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

  async function writeCopy(rootDir: string, bucket: string, archived: boolean): Promise<void> {
    await writeJsonlFile(join(rootDir, bucket, `${id}.jsonl`), [
      {
        type: 'user',
        sessionId: id,
        timestamp: '2026-01-01T00:00:00.000Z',
        message: { role: 'user', content: 'A prompt' }
      }
    ])
    if (archived) {
      await mkdir(join(rootDir, bucket, id))
      await writeFile(
        join(rootDir, bucket, id, 'archived.json'),
        JSON.stringify({ archived: true, at: '2026-01-01T02:00:00.000Z' })
      )
    }
  }

  it.each([
    { name: 'its own bucket', archived: ownBucket, live: null },
    { name: 'a moved bucket', archived: 'moved', live: null },
    { name: 'its own bucket, live copy elsewhere', archived: ownBucket, live: 'first/z-live' },
    { name: 'two moved buckets, one live', archived: 'a-stale', live: 'first/z-live' },
    { name: 'another bucket, live in its own', archived: 'a-stale', live: `first/${ownBucket}` },
    { name: 'one root, live in a later root', archived: ownBucket, live: `second/${ownBucket}` }
  ])('hides a Journal chat only without a live copy: $name', async ({ archived, live }) => {
    const roots = [join(root, 'first'), join(root, 'second')]
    await writeCopy(roots[0], archived, true)
    if (live) {
      await writeCopy(root, live, false)
    }
    const expected = new Set(live ? [] : [id])
    expect(await archivedClaudeJournalSessions([{ nativeId: id, cwd }], roots)).toEqual(expected)
    expect(await archivedClaudeJournalSessions([{ nativeId: id, cwd: null }], roots)).toEqual(
      expected
    )
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps a Journal chat visible when another Claude root is unreadable',
    async () => {
      const unreadableRoot = join(root, 'another-profile')
      await writeCopy(join(root, 'archives'), 'moved', true)
      await mkdir(unreadableRoot)
      await chmod(unreadableRoot, 0)
      try {
        const roots = [join(root, 'archives'), unreadableRoot]
        expect(await archivedClaudeJournalSessions([{ nativeId: id, cwd }], roots)).toEqual(
          new Set()
        )
      } finally {
        await chmod(unreadableRoot, 0o700)
      }
    }
  )

  it.each(['all sessions', 'project sessions'])(
    'keeps an archived Claude chat whose transcript moved to another bucket out of the %s scan',
    async (scope) => {
      const roots = isolatedScanRoots(root)
      const launchCwd = join(root, 'original')
      const movedCwd = join(root, 'moved')
      const bucket = join(roots.claudeProjectsDir, movedCwd.replace(/[^a-zA-Z0-9]/g, '-'))
      const archivedId = 'd3129807-c843-41ad-8c05-bcf22267da66'
      const transcript = join(bucket, `${archivedId}.jsonl`)
      const archivedAt = '2026-01-01T01:00:00.000Z'
      const turn = {
        type: 'user',
        sessionId: archivedId,
        timestamp: '2026-01-01T00:00:00.000Z',
        message: { role: 'user', content: 'Relocated conversation' }
      }
      // A moved transcript keeps its recorded cwd, so the journal row names the old folder.
      await writeJsonlFile(transcript, [
        { ...turn, cwd: launchCwd },
        { ...turn, cwd: movedCwd, timestamp: '2026-01-01T00:30:00.000Z' }
      ])
      await utimes(transcript, new Date(archivedAt), new Date(archivedAt))
      await mkdir(join(bucket, archivedId), { recursive: true })
      await writeFile(
        join(bucket, archivedId, 'archived.json'),
        JSON.stringify({ archived: true, at: archivedAt, by: 'sdk' })
      )
      seedJournalDb(roots.orcaJournalDbPath, [
        {
          record: makeRecord({
            sessionId: 'chat-relocated',
            provider: 'claude',
            workspaceId: `workspace-1::${launchCwd}`,
            workspaceKind: 'folder',
            launchDirectory: launchCwd,
            handle: { transport: 'claude-sdk', agent: 'claude', nativeId: archivedId }
          }),
          lastActivityAt: Date.parse(archivedAt),
          lastSequence: 3,
          messages: [{ itemId: 'r1', ordinal: 1, role: 'user', text: 'Relocated conversation' }]
        }
      ])
      const { sessions } = await scanAiVaultSessions({
        ...roots,
        claudeProfileProjectsDirs: [],
        wslHomeDirs: [],
        limit: 5,
        limitPerAgent: 5,
        ...(scope === 'project sessions' ? { scopePaths: [movedCwd], scopeOnly: true } : {})
      })
      expect(sessions.map((session) => session.title)).toEqual([])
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
