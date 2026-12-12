import { appendFile, copyFile, link, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions, scanAiVaultSessionsPaged } from '../session-scanner'
import {
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests,
  withSessionParseCacheDatabase
} from '../parse-cache/session-parse-cache-persistence'
import { resetSessionParseCacheForTests } from '../parse-cache/session-parse-cache-store'
import { inSessionParseFileLane } from '../parse-cache/session-parse-file-lane'
import { parseAgentSessionFileCached } from '../parse-cache/session-scanner-parse-cache'
import { trackAiVaultScanProgress } from '../scan-lifecycle/ai-vault-scan-progress'
import { CodexCompactListing } from './codex-compact-listing'
import { UnlimitedSessionIndex } from './unlimited-session-index'
import { historySession } from '../structured-sessions/structured-session-ownership.test-support'

let root = ''

afterEach(async () => {
  resetSessionParseCachePersistenceForTests()
  resetSessionParseCacheForTests()
  await rm(root, { recursive: true, force: true })
})

// More files than one fill batch, so aliases land in different batches and rows reload from the database.
it('pages an Unlimited list identical to the whole list across batch-split aliases', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-unlimited-paged-'))
  const primaryHome = join(root, 'codex-home')
  const primary = join(primaryHome, 'sessions')
  const managed = join(root, 'managed', 'codex-runtime-home', 'home', 'sessions')
  const shared = join(root, 'pi-omp')
  for (let index = 0; index < 700; index++) {
    const at = new Date(Date.UTC(2026, 4, 1, 0, index)).toISOString()
    const id = `019f0000-1111-7222-8333-${String(index).padStart(12, '0')}`
    const rel = join(
      '2026',
      '05',
      '01',
      `rollout-${at.slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`
    )
    const lines = [
      {
        timestamp: at,
        type: 'session_meta',
        payload: { id, timestamp: at, cwd: `/repo/p${index % 3}` }
      },
      {
        timestamp: at,
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: `q ${index}` }
      }
    ]
    const kind = index % 4
    await writeJsonlFile(join(kind === 3 ? managed : primary, rel), lines)
    if (kind === 0) {
      await mkdir(dirname(join(managed, rel)), { recursive: true })
      await link(join(primary, rel), join(managed, rel))
    } else if (kind === 1) {
      await copyFile(join(primary, rel), join(managed, rel))
    } else if (kind === 2) {
      await writeJsonlFile(join(managed, rel), [])
    }
  }
  // The preferred home holds only metadata; the managed copy is the readable one.
  for (let index = 0; index < 10; index++) {
    const at = new Date(Date.UTC(2026, 4, 3, 0, index)).toISOString()
    const id = `019f0000-2222-7222-8333-${String(index).padStart(12, '0')}`
    const rel = join(
      '2026',
      '05',
      '03',
      `rollout-${at.slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`
    )
    const meta = {
      timestamp: at,
      type: 'session_meta',
      payload: { id, timestamp: at, cwd: '/repo/m' }
    }
    await writeJsonlFile(join(primary, rel), [meta])
    await writeJsonlFile(join(managed, rel), [
      meta,
      {
        timestamp: at,
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: `m ${index}` }
      }
    ])
  }
  // Readable copies in two account homes: the lexically first wins, as one candidate, not the newer.
  const accounts = ['a', 'z'].map((name) => join(root, 'accounts', name, 'home', 'sessions'))
  for (let index = 0; index < 10; index++) {
    const at = new Date(Date.UTC(2026, 4, 4, 0, index)).toISOString()
    const later = new Date(Date.UTC(2026, 4, 4, 1, index)).toISOString()
    const id = `019f0000-3333-7222-8333-${String(index).padStart(12, '0')}`
    const rel = join(
      '2026',
      '05',
      '04',
      `rollout-${at.slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`
    )
    const lines = [
      { timestamp: at, type: 'session_meta', payload: { id, timestamp: at, cwd: '/repo/a' } },
      {
        timestamp: at,
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: `a ${index}` }
      }
    ]
    await writeJsonlFile(join(accounts[0], rel), lines)
    await writeJsonlFile(join(accounts[1], rel), [
      ...lines,
      {
        timestamp: later,
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: `z ${index}` }
      }
    ])
  }
  for (let index = 0; index < 600; index++) {
    const at = new Date(Date.UTC(2026, 4, 2, 0, index)).toISOString()
    const id = `cccccccc-dddd-4eee-8fff-${String(index).padStart(12, '0')}`
    await writeJsonlFile(
      join(
        shared,
        `--repo--${index}--`,
        index % 2 ? `${at.replace(/:/g, '-')}_${id}.jsonl` : `${id}.jsonl`
      ),
      index % 2
        ? [
            { type: 'session', version: 3, id, cwd: '/repo/app', title: 't', timestamp: at },
            { type: 'model_change', model: 'gpt-5.4-mini', timestamp: at },
            {
              type: 'message',
              message: { role: 'user', content: [{ type: 'text', text: `omp ${index}` }] },
              timestamp: at
            }
          ]
        : [
            { type: 'session', id, cwd: '/repo/app', timestamp: at },
            { type: 'message', message: { role: 'user', content: `pi ${index}` }, timestamp: at }
          ]
    )
  }
  initSessionParseCachePersistence({
    filePath: join(root, 'cache', 'cache.json'),
    appVersion: 'test'
  })
  const options = {
    ...isolatedScanRoots(root),
    codexSessionsDir: primary,
    defaultCodexHomeDir: primaryHome,
    additionalCodexSessionsDirs: [managed, ...accounts],
    piSessionsDir: shared,
    ompSessionsDir: shared,
    unlimited: true
  }

  for (const pass of ['cold', 'warm', 'read-only', 'recovered']) {
    if (pass === 'recovered') {
      // Writes lost in an earlier scan must not leave rows that neither tier really has.
      withSessionParseCacheDatabase((db) => db.pragma('query_only = OFF'), undefined)
    }
    if (pass === 'read-only') {
      // Rows changed after the database stops taking writes must not come back stale or missing.
      withSessionParseCacheDatabase((db) => db.pragma('query_only = ON'), undefined)
      for (let index = 0; index < 700; index += 7) {
        const at = new Date(Date.UTC(2026, 4, 1, 0, index)).toISOString()
        const id = `019f0000-1111-7222-8333-${String(index).padStart(12, '0')}`
        const rel = join(
          '2026',
          '05',
          '01',
          `rollout-${at.slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`
        )
        const file = join(index % 4 === 3 ? managed : primary, rel)
        await appendFile(
          file,
          `${JSON.stringify({ timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: `more ${index}` } })}\n`
        )
      }
    }
    const paged = await scanAiVaultSessionsPaged(options)
    expect(Boolean(paged.pages), pass).toBe(pass !== 'read-only')
    const rows: AiVaultSession[] = paged.pages ? [] : paged.result.sessions
    for await (const page of paged.pages?.(200) ?? []) {
      rows.push(...page)
    }
    const whole = await scanAiVaultSessions(options)
    expect([rows.length, whole.sessions.length], pass).toEqual([1320, 1320])
    expect(JSON.stringify(rows), pass).toBe(JSON.stringify(whole.sessions))
  }
})

// Copies of one rollout in several Codex homes are chosen as one candidate, so they parse in one chunk.
it('reads copies of a Codex rollout from several homes back in the same chunk', () => {
  const listing = new CodexCompactListing()
  const name = (index: number): string =>
    `rollout-2026-05-01T00-00-00-019f0000-5555-7222-8333-${String(index).padStart(12, '0')}.jsonl`
  for (const home of ['/one/sessions', '/two/sessions']) {
    for (let index = 0; index < 1_200; index++) {
      // Every third file has a legacy name; legacy copies are compared by name too, so they chunk the same.
      const path = join(
        home,
        '2026',
        '05',
        '01',
        index % 3 ? name(index) : `rollout-legacy-${index}.jsonl`
      )
      listing.add(home, {
        path,
        mtimeMs: index,
        modifiedAt: new Date(index).toISOString(),
        sizeBytes: 1,
        sidecar: 'none',
        dev: 1,
        ino: index,
        nlink: 1
      })
    }
  }
  const chunks = [...listing.chunks(501)].map((chunk) =>
    chunk.flatMap((discovery) => discovery.files.map((file) => basename(file.path)))
  )
  expect(chunks.map((chunk) => chunk.length)).toEqual([502, 502, 502, 502, 392])
  for (const chunk of chunks) {
    expect(new Set(chunk).size * 2).toBe(chunk.length)
  }
})

// Copies of one rollout parsed in different batches resolve as their single candidate would.
it('keeps the candidate choice for Codex copies that land in different batches', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-unlimited-aliases-'))
  const name = 'rollout-2026-05-04T00-00-00-019f0000-4444-7222-8333-000000000001.jsonl'
  const copy = (home: string | null, overrides: Partial<AiVaultSession>): AiVaultSession => {
    const filePath = join(home ?? '/primary', 'sessions', '2026', '05', '04', name)
    return historySession({
      id: `local:codex:s:${filePath}`,
      sessionId: 's',
      filePath,
      codexHome: home,
      ...overrides
    })
  }
  const index = new UnlimitedSessionIndex(async () => [], false)
  const empty = copy(null, { messageCount: 0, updatedAt: '2026-05-04T00:00:00.000Z' })
  const readableA = copy('/accounts/codex-accounts/a/home', {
    updatedAt: '2026-05-04T00:00:00.000Z'
  })
  const newerZ = copy('/accounts/codex-accounts/z/home', { updatedAt: '2026-05-04T05:00:00.000Z' })
  for (const batch of [[newerZ], [empty], [readableA]]) {
    index.addSessions(batch)
  }
  await index.finish()
  const rows: AiVaultSession[] = []
  for await (const page of index.pages(200, [])) {
    rows.push(...page)
  }
  expect(rows.map((row) => row.filePath)).toEqual([readableA.filePath])
})

// A concurrent search parse can claim the bare path as OMP while Unlimited waits for the same lane as Pi.
it('pages the Pi row when concurrent search stores the bare-path OMP row first', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-unlimited-pi-omp-race-'))
  const ompRoot = join(root, 'omp')
  const piRoot = join(ompRoot, 'pi')
  const sessionId = 'dddddddd-eeee-4fff-8000-000000000001'
  const at = '2026-05-05T00:00:00.000Z'
  const filePath = join(piRoot, '--repo--app--', `${sessionId}.jsonl`)
  await writeJsonlFile(filePath, [
    { type: 'session', version: 3, id: sessionId, cwd: '/repo/app', timestamp: at },
    { type: 'message', message: { role: 'user', content: 'pi race prompt' }, timestamp: at }
  ])
  initSessionParseCachePersistence({
    filePath: join(root, 'cache', 'cache.json'),
    appVersion: 'test'
  })
  const fileStat = await stat(filePath)
  const file = {
    path: filePath,
    mtimeMs: fileStat.mtimeMs,
    modifiedAt: fileStat.mtime.toISOString(),
    sizeBytes: fileStat.size,
    sidecar: 'none' as const
  }

  let releaseLane!: () => void
  const laneGate = new Promise<void>((resolve) => {
    releaseLane = resolve
  })
  let readingStarted!: () => void
  const enteredReading = new Promise<void>((resolve) => {
    readingStarted = resolve
  })
  const controller = new AbortController()
  const stopProgress = trackAiVaultScanProgress(controller.signal, (work) => {
    if (work.stage === 'reading') {
      readingStarted()
    }
  })
  try {
    const laneHolder = inSessionParseFileLane(filePath, () => laneGate)
    const searchOmp = parseAgentSessionFileCached({ agent: 'omp', file, codexHome: null }, 'linux')
    const pagedPromise = scanAiVaultSessionsPaged({
      ...isolatedScanRoots(root),
      platform: 'linux',
      signal: controller.signal,
      ompSessionsDir: ompRoot,
      piSessionsDir: piRoot,
      unlimited: true
    })

    // Wait for discovery to enter the reading phase, then yield so the Pi scan queues on the lane.
    await enteredReading
    await new Promise((resolve) => setTimeout(resolve, 0))
    releaseLane()
    await laneHolder
    const ompRow = await searchOmp
    expect(ompRow?.agent).toBe('omp')

    const paged = await pagedPromise
    expect(Boolean(paged.pages)).toBe(true)
    const rows: AiVaultSession[] = []
    for await (const page of paged.pages?.(200) ?? []) {
      rows.push(...page)
    }
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      agent: 'pi',
      id: `local:pi:${sessionId}:${filePath}`,
      resumeCommand: `cd '/repo/app' && pi --session '${sessionId}'`
    })
  } finally {
    stopProgress()
  }
})
