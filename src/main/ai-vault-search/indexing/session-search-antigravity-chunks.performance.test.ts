// Perf contract for PR #54985 / STA-21993:
// Warm Antigravity chunk discovery must not readdir/stat every chunk on unchanged series,
// and chunked Antigravity transcripts must resume incrementally on tail append and chunk rotation.

import { appendFile, mkdir, mkdtemp, rm, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { SessionDiscoveryStatCache } from '../../ai-vault/discovery/session-discovery-stat-cache'
import {
  createSessionParseStats,
  parseAgentSessionFileCached
} from '../../ai-vault/parse-cache/session-scanner-parse-cache'
import { antigravityDiscoveries } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-sources'
import { resolveCachedConversationLogs } from '../../ai-vault/scanners/antigravity/antigravity-slot-layout-cache'
import { isolatedScanRoots } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import * as wslFs from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { runSessionSearchPass } from './session-search-pass'

const QUIET_TIME_MS = Date.parse('2026-05-01T10:00:00.000Z')
const QUIET_CUTOFF_MS = Date.parse('2026-05-02T10:00:00.000Z')

it('avoids full chunk readdir/stat on warm scans and resumes chunked parses incrementally', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-antigravity-chunk-perf-'))
  const home = join(root, 'provider-home')
  const hubBrain = join(home, '.gemini', 'antigravity', 'brain')
  const seriesDir = join(
    hubBrain,
    'perf-conv',
    '.system_generated',
    'logs',
    'chunks',
    'transcript_full'
  )
  try {
    await mkdir(seriesDir, { recursive: true })
    const chunkPaths: string[] = []
    const quietTime = new Date(QUIET_TIME_MS)
    for (let index = 0; index < 10; index++) {
      const chunkPath = join(seriesDir, `${String(index).padStart(8, '0')}.jsonl`)
      const line = `${JSON.stringify({
        source: index === 0 ? 'USER_EXPLICIT' : 'MODEL',
        type: index === 0 ? 'USER_INPUT' : 'PLANNER_RESPONSE',
        created_at: `2026-05-01T10:${String(index).padStart(2, '0')}:00.000Z`,
        content: index === 0 ? '<USER_REQUEST>perfopening</USER_REQUEST>' : `chunk-${index}-body`
      })}\n`
      await writeFile(chunkPath, line)
      await utimes(chunkPath, quietTime, quietTime)
      chunkPaths.push(chunkPath)
    }
    await utimes(seriesDir, quietTime, quietTime)

    const discover = async (statCache?: SessionDiscoveryStatCache) => {
      const [discovery] = await Promise.all(
        antigravityDiscoveries(
          {
            antigravityAppHome: home,
            antigravityBrainDir: hubBrain,
            includeAntigravityIdeSessions: false,
            statCache
          },
          [],
          100,
          []
        )
      )
      return discovery.files.find((f) => f.path.includes('perf-conv'))!
    }

    const file1 = await discover()
    const stats1 = createSessionParseStats()
    await parseAgentSessionFileCached(
      { agent: 'antigravity', file: file1, codexHome: null },
      process.platform,
      stats1
    )
    expect(stats1.fullParses).toBe(1)
    expect(stats1.incremental).toBe(0)

    const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
    const lstatSpy = vi.spyOn(wslFs, 'wslGatedLstat')
    const isChunkPath = (p: string) =>
      p.startsWith(`${seriesDir}/`) || p.startsWith(`${seriesDir}\\`)
    try {
      // Warm active scan: 0 series readdirs, 1 tail chunk lstat instead of 10.
      const warmFile = await discover()
      expect(warmFile.sizeBytes).toBe(file1.sizeBytes)
      expect(readdirSpy.mock.calls.filter(([p]) => p === seriesDir)).toHaveLength(0)
      expect(lstatSpy.mock.calls.filter(([p]) => isChunkPath(p))).toHaveLength(1)

      // Quiet scan with SessionDiscoveryStatCache: 0 series readdirs, 0 chunk lstats.
      const committed = new Map([
        [
          file1.path,
          {
            mtimeMs: file1.mtimeMs,
            sizeBytes: file1.sizeBytes ?? null,
            identity:
              file1.dev !== undefined && file1.ino !== undefined
                ? { dev: file1.dev, ino: file1.ino }
                : null
          }
        ]
      ])
      const statCache = new SessionDiscoveryStatCache((path) => committed.get(path))
      statCache.beginPass(QUIET_CUTOFF_MS, false)
      await discover(statCache)
      statCache.endPass()

      readdirSpy.mockClear()
      lstatSpy.mockClear()
      statCache.beginPass(QUIET_CUTOFF_MS, true)
      const quietFile = await discover(statCache)
      statCache.endPass()
      expect(quietFile.sizeBytes).toBe(file1.sizeBytes)
      expect(readdirSpy.mock.calls.filter(([p]) => p === seriesDir)).toHaveLength(0)
      expect(lstatSpy.mock.calls.filter(([p]) => isChunkPath(p))).toHaveLength(0)
    } finally {
      readdirSpy.mockRestore()
      lstatSpy.mockRestore()
    }

    // Tail append resumes incrementally, reading only the appended bytes.
    const appendedLine = `${JSON.stringify({
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-05-01T10:15:00.000Z',
      content: 'tailchunkappendedneedle'
    })}\n`
    await appendFile(chunkPaths[9], appendedLine)
    const stats2 = createSessionParseStats()
    await parseAgentSessionFileCached(
      { agent: 'antigravity', file: await discover(), codexHome: null },
      process.platform,
      stats2
    )
    expect(stats2.incremental).toBe(1)
    expect(stats2.fullParses).toBe(0)
    expect(stats2.bytesRead).toBe(121)

    // Chunk rotation resumes incrementally, reading only chunk 10.
    const chunk10Line = `${JSON.stringify({
      source: 'USER',
      type: 'REQUEST',
      created_at: '2026-05-01T10:20:00.000Z',
      content: '<USER_REQUEST>rotatedchunkneedle</USER_REQUEST>'
    })}\n`
    await writeFile(join(seriesDir, '00000010.jsonl'), chunk10Line)
    const stats3 = createSessionParseStats()
    await parseAgentSessionFileCached(
      { agent: 'antigravity', file: await discover(), codexHome: null },
      process.platform,
      stats3
    )
    expect(stats3.incremental).toBe(1)
    expect(stats3.fullParses).toBe(0)
    expect(stats3.bytesRead).toBe(135)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reuses dev=0 nonzero-ino stats, observes slot logs dirs, and shares discovery listings with retirement', async () => {
  // A & B: dev=0 with nonzero inode reuses; dev=0 & ino=0 does not; slot logs observation feeds statCache.
  const logsDir = join('/slot-root', 'brain', 'conv-1', '.system_generated', 'logs')
  const wslPath = join(logsDir, 'transcript.jsonl')
  const zeroPath = join(logsDir, 'transcript_full.jsonl')
  const rows = new Map([
    [wslPath, { mtimeMs: QUIET_TIME_MS, sizeBytes: 42, identity: { dev: 0, ino: 99 } }],
    [zeroPath, { mtimeMs: QUIET_TIME_MS, sizeBytes: 42, identity: { dev: 0, ino: 0 } }]
  ])
  const statCache = new SessionDiscoveryStatCache((path) => rows.get(path))
  const brain = {
    brainDev: 1,
    brainIno: 1,
    brainMtimeMs: QUIET_TIME_MS,
    observedAt: QUIET_CUTOFF_MS,
    conversationIds: ['conv-1'],
    conversationsById: new Map(),
    logsByConversationId: new Map()
  }
  const dirFs = {
    lstatDirIdentity: async () => ({ dev: 1, ino: 2, mtimeMs: QUIET_TIME_MS }),
    readDirSafe: async () => []
  }
  statCache.beginPass(QUIET_CUTOFF_MS, false)
  await resolveCachedConversationLogs(
    brain,
    join('/slot-root', 'brain'),
    'conv-1',
    dirFs,
    statCache
  )
  statCache.endPass()
  statCache.beginPass(QUIET_CUTOFF_MS, true)
  await resolveCachedConversationLogs(
    brain,
    join('/slot-root', 'brain'),
    'conv-1',
    dirFs,
    statCache
  )
  expect(statCache.reusable(wslPath)?.file.sizeBytes).toBe(42)
  expect(statCache.reusable(zeroPath)).toBeUndefined()
  statCache.endPass()

  // C: retirement reuses this pass's discovery listing without a second readdir, yet still retires deleted files.
  const root = await mkdtemp(join(tmpdir(), 'orca-search-pass-listings-'))
  const store = new SessionSearchStore(join(root, 'search.sqlite'))
  const unregister = registerSessionSearchIndexConsumer(store)
  const readdirSpy = vi.spyOn(wslFs, 'wslGatedReaddir')
  try {
    const roots = isolatedScanRoots(root)
    const projDir = join(roots.claudeProjectsDir, 'proj')
    await mkdir(projDir, { recursive: true })
    const paths = ['a', 'b', 'c'].map((id) =>
      join(projDir, `00000000-0000-4000-8000-00000000000${id}.jsonl`)
    )
    for (const [i, filePath] of paths.entries()) {
      await writeFile(
        filePath,
        `${JSON.stringify({ type: 'user', sessionId: `s-${i}`, cwd: '/repo', timestamp: new Date(QUIET_TIME_MS + i * 1000).toISOString(), message: { role: 'user', content: `tok-${i}` } })}\n`
      )
      const t = new Date(QUIET_TIME_MS + i * 1000)
      await utimes(filePath, t, t)
    }
    await runSessionSearchPass({
      store,
      roots,
      full: true,
      recentPerAgent: 1,
      listings: new SessionSearchDirectoryListings()
    })
    expect(store.files()).toHaveLength(3)

    readdirSpy.mockClear()
    await runSessionSearchPass({
      store,
      roots,
      full: false,
      recentPerAgent: 1,
      listings: new SessionSearchDirectoryListings()
    })
    expect(readdirSpy.mock.calls.filter(([dir]) => dir === projDir)).toHaveLength(1)

    await unlink(paths[0]!)
    readdirSpy.mockClear()
    await runSessionSearchPass({
      store,
      roots,
      full: false,
      recentPerAgent: 1,
      listings: new SessionSearchDirectoryListings()
    })
    expect(readdirSpy.mock.calls.filter(([dir]) => dir === projDir)).toHaveLength(1)
    expect(store.files().map((row) => row.path)).not.toContain(paths[0])
  } finally {
    readdirSpy.mockRestore()
    unregister()
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
