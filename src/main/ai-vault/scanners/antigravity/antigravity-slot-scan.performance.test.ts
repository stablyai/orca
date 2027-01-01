// Perf contract for STA-28387 (regression introduced in #68826):
// Scanning isolated Antigravity slots under `<userData>/agy-sessions` must not serially walk
// all 5 directory levels per slot or re-query every slot's `conversation_summaries.db` on warm
// uncached scans and active journal-backed slots.

import { mkdir, mkdtemp, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WslTranscriptFsAccess from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type * as OrcaJournalWorker from '../orca-journal/session-scanner-orca-journal-worker'

const counts = vi.hoisted(() => ({
  slotReaddirs: 0,
  transcriptStats: 0,
  summaryWorkspaceQueries: 0,
  summaryTitleQueries: 0,
  slotsRootPrefix: '',
  transcriptStatPrefix: ''
}))

vi.mock('../../../native-chat/transcript-filesystem/wsl-transcript-fs-access', async (orig) => {
  const actual = await orig<typeof WslTranscriptFsAccess>()
  const wslGatedReaddir: typeof actual.wslGatedReaddir = (path, ...rest) => {
    if (counts.slotsRootPrefix && path.startsWith(counts.slotsRootPrefix)) {
      counts.slotReaddirs += 1
    }
    return actual.wslGatedReaddir(path, ...rest)
  }
  const wslGatedStat: typeof actual.wslGatedStat = (path, ...rest) => {
    if (
      counts.transcriptStatPrefix &&
      path.startsWith(counts.transcriptStatPrefix) &&
      path.endsWith('.jsonl')
    ) {
      counts.transcriptStats += 1
    }
    return actual.wslGatedStat(path, ...rest)
  }
  return { ...actual, wslGatedReaddir, wslGatedStat }
})

vi.mock('../orca-journal/session-scanner-orca-journal-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof OrcaJournalWorker>()
  const { handleOrcaJournalSqliteRequest } =
    await import('../orca-journal/session-scanner-orca-journal-sqlite-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const client = new actual.OrcaJournalSqliteWorkerClient({
    workerFactory: inProcessWorker(handleOrcaJournalSqliteRequest).factory
  })
  return {
    ...actual,
    getOrcaJournalSqliteClient: async () => client,
    discoverOrcaJournalRowsViaWorker: (args: Parameters<typeof client.discover>[0]) =>
      client.discover(args),
    parseOrcaJournalSessionViaWorker: (args: Parameters<typeof client.parse>[0]) =>
      client.parse(args),
    captureOrcaJournalSessionViaWorker: (args: Parameters<typeof client.capture>[0]) =>
      client.capture(args)
  }
})

vi.mock('../opencode/reader-transport/session-scanner-opencode-sqlite-shared-client', async () => {
  const { OpenCodeSqliteWorkerClient } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
  const { handleOpenCodeSqliteRequest } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const client = new OpenCodeSqliteWorkerClient({
    workerFactory: inProcessWorker((request: Parameters<typeof handleOpenCodeSqliteRequest>[0]) => {
      if (request.kind === 'antigravity-summary-workspaces') {
        counts.summaryWorkspaceQueries += 1
      } else if (request.kind === 'antigravity-summary-titles') {
        counts.summaryTitleQueries += 1
      }
      return handleOpenCodeSqliteRequest(request)
    }).factory
  })
  return { getNativeOpenCodeSqliteClient: async () => client }
})

import Database from '../../../sqlite/sync-database'
import { antigravitySessionSlotRoots } from '../../../antigravity/sessions/antigravity-session-slot-lookup'
import { antigravitySessionSlotDir } from '../../../antigravity/sessions/antigravity-session-store'
import { closeCachedAntigravitySummaryDb } from './session-scanner-antigravity-summaries-db-cache'
import { antigravityDiscoveries } from './session-scanner-antigravity-sources'
import { SessionDiscoveryStatCache } from '../../discovery/session-discovery-stat-cache'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import {
  isolatedScanRoots,
  writeAntigravityTranscript,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'
import {
  acpHandle,
  makeRecord,
  seedJournalDb
} from '../orca-journal/session-scanner-orca-journal-seed.test-fixture'

// Fixed quiet timestamps far in the past so directory/DB mtime granularity guards pass without wall-clock calls.
const BASE_TIME = 1_750_000_000_000
const NEW_CONV_TIME = 1_750_010_000_000
const QUIET_CUTOFF_TIME = BASE_TIME + 86_400_000

function resetCounts(prefix: string, transcriptPrefix = ''): void {
  counts.slotReaddirs = 0
  counts.transcriptStats = 0
  counts.summaryWorkspaceQueries = 0
  counts.summaryTitleQueries = 0
  counts.slotsRootPrefix = prefix
  counts.transcriptStatPrefix = transcriptPrefix
}

function writeSummaryDb(dbPath: string, rows: { id: string; cwd: string; title: string }[]): void {
  const db = new Database(dbPath)
  try {
    db.pragma('synchronous = OFF')
    db.exec(
      "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL, title TEXT, parent_conversation_id TEXT NOT NULL DEFAULT '', last_modified_time DATETIME NOT NULL DEFAULT '')"
    )
    const ins = db.prepare(
      "INSERT INTO conversation_summaries VALUES (?, ?, ?, '', '2026-12-14T10:00:00Z')"
    )
    for (const r of rows) {
      ins.run(r.id, JSON.stringify([pathToFileURL(r.cwd).href]), r.title)
    }
  } finally {
    db.close()
  }
}

async function seedSlot(args: {
  slotDir: string
  cwd: string
  conversations: { id: string; text: string; title: string; mtimeMs: number }[]
  mtimeMs: number
}): Promise<void> {
  const brain = join(args.slotDir, 'brain')
  for (const conv of args.conversations) {
    const txPath = await writeAntigravityTranscript(brain, conv.id, [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: new Date(conv.mtimeMs).toISOString(),
        content: `<USER_REQUEST>${conv.text}</USER_REQUEST>`
      }
    ])
    const t = new Date(conv.mtimeMs)
    await utimes(txPath, t, t)
    await utimes(join(brain, conv.id, '.system_generated', 'logs'), t, t)
    await utimes(join(brain, conv.id), t, t)
  }
  const dbPath = join(args.slotDir, 'conversation_summaries.db')
  writeSummaryDb(
    dbPath,
    args.conversations.map((c) => ({ id: c.id, cwd: args.cwd, title: c.title }))
  )
  const slotT = new Date(args.mtimeMs)
  await utimes(dbPath, slotT, slotT)
  await utimes(brain, slotT, slotT)
}

describe('isolated Antigravity slot scan perf contract (STA-28387)', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-slot-perf-'))
    resetSessionParseCacheForTests()
  })

  afterEach(async () => {
    closeCachedAntigravitySummaryDb()
    resetSessionParseCacheForTests()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  async function createWorkspaces(): Promise<string[]> {
    const cwds = Array.from({ length: 6 }, (_, i) => join(root, `repo-${i}`))
    await Promise.all(cwds.map((c) => mkdir(c, { recursive: true })))
    return cwds
  }

  it('bounds slot readdirs and summary SQLite queries for journal-backed slots across cold, warm, scoped, and live-mutation scans', async () => {
    const cwds = await createWorkspaces()

    // 24 slots: 21 single-conversation active in journal + 3 cleared with 2 convs each.
    const journalUserData = join(root, 'ud-journal')
    const journalScanDir = join(root, 'scan-journal')
    await mkdir(journalScanDir, { recursive: true })
    const journalSlotsRoot = join(journalUserData, 'agy-sessions')
    const journalRoots = {
      ...isolatedScanRoots(journalScanDir),
      antigravitySessionSlotsDirs: antigravitySessionSlotRoots(journalUserData, { userHome: root })
    }
    const journalSeeds: Parameters<typeof seedJournalDb>[1][number][] = []
    await Promise.all(
      Array.from({ length: 24 }, async (_, i) => {
        const chatId = `832199e5-dead-4eef-b001-${String(i).padStart(12, '0')}`
        const cwd = cwds[i % cwds.length]!
        const slotDir = antigravitySessionSlotDir(journalUserData, chatId)
        const mtimeMs = BASE_TIME + i * 1_000
        const activeId = `conv-active-${i}`
        const convs =
          i < 3
            ? [
                {
                  id: `conv-cleared-${i}`,
                  text: `Cleared ${i}`,
                  title: `Cleared Title ${i}`,
                  mtimeMs: mtimeMs - 500
                },
                { id: activeId, text: `Active ${i}`, title: `Active Title ${i}`, mtimeMs }
              ]
            : [{ id: activeId, text: `Active ${i}`, title: `Active Title ${i}`, mtimeMs }]
        await seedSlot({ slotDir, cwd, conversations: convs, mtimeMs })
        journalSeeds.push({
          record: makeRecord({
            sessionId: chatId,
            provider: 'antigravity',
            workspaceId: `repo::${cwd}`,
            launchDirectory: cwd,
            conversationName: `Active Title ${i}`,
            handle: acpHandle('antigravity', activeId)
          }),
          lastActivityAt: mtimeMs,
          lastSequence: 4,
          messages: [{ itemId: `m-${i}`, ordinal: 1, role: 'user' as const, text: `Active ${i}` }]
        })
      })
    )
    seedJournalDb(journalRoots.orcaJournalDbPath, journalSeeds)

    // Cold uncached scan: skips `<slot>/` and `.system_generated/` listings and avoids workspace SQLite queries for active journal slots.
    resetCounts(journalSlotsRoot)
    const coldJournal = await scanAiVaultSessions({
      ...journalRoots,
      limit: 50,
      limitPerAgent: 50
    })
    expect(coldJournal.sessions).toHaveLength(27)
    expect(counts.slotReaddirs).toBe(79) // 1 root + 24 brain + 27 conv + 27 logs (before: 130)
    expect(counts.summaryWorkspaceQueries).toBe(3) // only the 3 cleared slots (before: 24)
    expect(counts.summaryTitleQueries).toBe(24)

    // Warm uncached scan (e.g. 60s list-cache expiry / forced refresh): 1 readdir, 0 SQLite queries.
    resetCounts(journalSlotsRoot)
    const warmJournal = await scanAiVaultSessions({
      ...journalRoots,
      limit: 50,
      limitPerAgent: 50
    })
    expect(warmJournal.sessions).toHaveLength(27)
    expect(counts.slotReaddirs).toBe(1)
    expect(counts.summaryWorkspaceQueries).toBe(0)
    expect(counts.summaryTitleQueries).toBe(0)

    // Scoped scan on 1 of 6 workspaces: 1 readdir, 0 SQLite queries.
    resetCounts(journalSlotsRoot)
    const scopedJournal = await scanAiVaultSessions({
      ...journalRoots,
      limit: 50,
      scopePaths: [cwds[0]!],
      scopeOnly: true
    })
    expect(scopedJournal.sessions).toHaveLength(5) // 4 active + 1 cleared in repo-0
    expect(counts.slotReaddirs).toBe(1)
    expect(counts.summaryWorkspaceQueries).toBe(0)
    expect(counts.summaryTitleQueries).toBe(0)

    // Live mutation: a `/resume` title rename in a cleared slot DB invalidates the summary cache.
    const slot0Dir = antigravitySessionSlotDir(
      journalUserData,
      '832199e5-dead-4eef-b001-000000000000'
    )
    const db0 = new Database(join(slot0Dir, 'conversation_summaries.db'))
    try {
      db0.pragma('synchronous = OFF')
      db0
        .prepare('UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?')
        .run('Renamed Cleared Chat', 'conv-cleared-0')
    } finally {
      db0.close()
    }
    const afterRename = await scanAiVaultSessions({
      ...journalRoots,
      limit: 50,
      limitPerAgent: 50
    })
    expect(afterRename.sessions.find((s) => s.sessionId === 'conv-cleared-0')?.title).toBe(
      'Renamed Cleared Chat'
    )

    // Live mutation: adding a second conversation to a previously single-conv active slot discovers it.
    const slot10Dir = antigravitySessionSlotDir(
      journalUserData,
      '832199e5-dead-4eef-b001-000000000010'
    )
    await writeAntigravityTranscript(join(slot10Dir, 'brain'), 'conv-newly-cleared-10', [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: new Date(NEW_CONV_TIME).toISOString(),
        content: '<USER_REQUEST>Newly cleared conversation</USER_REQUEST>'
      }
    ])
    const afterNewConv = await scanAiVaultSessions({
      ...journalRoots,
      limit: 50,
      limitPerAgent: 50
    })
    expect(afterNewConv.sessions.some((s) => s.sessionId === 'conv-newly-cleared-10')).toBe(true)
  })

  it('reuses verified layout and quiet full-transcript stats across standalone brain and slot roots without statting compact siblings', async () => {
    const brainRoot = join(root, 'standalone-brain')
    const slotUserData = join(root, 'ud-stat-cache')
    const slotsRoot = join(slotUserData, 'agy-sessions')
    const quietDate = new Date(BASE_TIME)

    const seedPairedConv = async (targetBrain: string, convId: string): Promise<string> => {
      const logsDir = join(targetBrain, convId, '.system_generated', 'logs')
      const compactPath = join(logsDir, 'transcript.jsonl')
      const fullPath = join(logsDir, 'transcript_full.jsonl')
      const records = [
        {
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: quietDate.toISOString(),
          content: `<USER_REQUEST>quiet ${convId}</USER_REQUEST>`
        }
      ]
      await writeJsonlFile(compactPath, records)
      await writeJsonlFile(fullPath, records)
      await utimes(compactPath, quietDate, quietDate)
      await utimes(fullPath, quietDate, quietDate)
      await utimes(logsDir, quietDate, quietDate)
      await utimes(join(targetBrain, convId, '.system_generated'), quietDate, quietDate)
      await utimes(join(targetBrain, convId), quietDate, quietDate)
      return fullPath
    }

    const brainFull0 = await seedPairedConv(brainRoot, 'brain-conv-0')
    const brainFull1 = await seedPairedConv(brainRoot, 'brain-conv-1')
    await utimes(brainRoot, quietDate, quietDate)

    const slot0Brain = join(
      antigravitySessionSlotDir(slotUserData, '832199e5-dead-4eef-b002-000000000000'),
      'brain'
    )
    const slot1Brain = join(
      antigravitySessionSlotDir(slotUserData, '832199e5-dead-4eef-b002-000000000001'),
      'brain'
    )
    const slotFull0 = await seedPairedConv(slot0Brain, 'slot-conv-0')
    const slotFull1 = await seedPairedConv(slot1Brain, 'slot-conv-1')
    await utimes(slot0Brain, quietDate, quietDate)
    await utimes(slot1Brain, quietDate, quietDate)

    // Mirror session-search.sqlite: only preferred transcript_full.jsonl rows stay committed.
    const committed = new Map<
      string,
      { mtimeMs: number; sizeBytes: number; identity: { dev: number; ino: number } }
    >()
    for (const fullPath of [brainFull0, brainFull1, slotFull0, slotFull1]) {
      const info = await stat(fullPath)
      committed.set(fullPath, {
        mtimeMs: info.mtimeMs,
        sizeBytes: info.size,
        identity: { dev: info.dev, ino: info.ino }
      })
    }
    const statCache = new SessionDiscoveryStatCache((path) => committed.get(path))
    const runDiscover = () =>
      Promise.all(
        antigravityDiscoveries(
          {
            antigravityAppHome: root,
            antigravityBrainDir: brainRoot,
            antigravitySessionSlotsDirs: [slotsRoot],
            includeAntigravityIdeSessions: false,
            statCache
          },
          [],
          50,
          []
        )
      )

    // Pass 1 (full restat): warms layout caches for standalone brain and slot roots.
    statCache.beginPass(QUIET_CUTOFF_TIME, false)
    await runDiscover()
    statCache.endPass()

    // Pass 2 (reuse): 0 standalone brain readdirs, 1 slots root readdir, 0 transcript stats.
    resetCounts(root, root)
    statCache.beginPass(QUIET_CUTOFF_TIME, true)
    const [brainDiscovery, slotDiscovery] = await runDiscover()
    statCache.endPass()
    expect(counts.slotReaddirs).toBe(1)
    expect(counts.transcriptStats).toBe(0)
    expect(brainDiscovery?.files.map((file) => file.path).sort()).toEqual(
      [brainFull0, brainFull1].sort()
    )
    expect(slotDiscovery?.files.map((file) => file.path).sort()).toEqual(
      [slotFull0, slotFull1].sort()
    )

    // Live mutation: a new conversation added under standalone brainRoot invalidates its cache.
    const addedFull = join(
      brainRoot,
      'brain-conv-2',
      '.system_generated',
      'logs',
      'transcript_full.jsonl'
    )
    await writeJsonlFile(addedFull, [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: new Date(NEW_CONV_TIME).toISOString(),
        content: '<USER_REQUEST>added conversation</USER_REQUEST>'
      }
    ])
    statCache.beginPass(QUIET_CUTOFF_TIME, true)
    const [afterAdd] = await runDiscover()
    statCache.endPass()
    expect(afterAdd?.files.some((file) => file.path === addedFull)).toBe(true)
  })
})
