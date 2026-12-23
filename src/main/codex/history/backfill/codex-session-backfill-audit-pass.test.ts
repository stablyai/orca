import type * as Fs from 'node:fs/promises'
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { collectPendingHealThreads } from '../index/codex-session-index-heal-state'
import {
  backfillManagedCodexSessionsIntoSystemHome,
  resolveCodexSessionBackfillPaths,
  startCodexSessionBackfillInBackground
} from './codex-session-backfill'
import { createCodexSessionBackfillAuditPass } from './codex-session-backfill-audit-pass'
import {
  hasCompletedCodexSessionBackfillMarker,
  markCodexSessionBackfillMarkerPending
} from './codex-session-backfill-marker'

vi.mock('../../app-server/codex-app-server-session', () => ({}))
vi.mock('../../configuration/homes/codex-home-paths', () => ({
  resolveOrcaManagedCodexHomePath: () => join(root, 'managed'),
  getOrcaManagedCodexHomePath: () => join(root, 'managed'),
  getImplicitCodexHomePath: () => join(root, 'system'),
  getSystemCodexHomePath: () => join(root, 'system'),
  getCodexSessionBackfillStateDirPath: () => root
}))
vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof Fs>()
  return { ...fs, readFile: vi.fn(fs.readFile), appendFile: vi.fn(fs.appendFile) }
})
let root: string
let paths: ReturnType<typeof resolveCodexSessionBackfillPaths>
const thread = '11111111-0000-4000-8000-000000000000'
const rollout = (stamp: string, id = thread) =>
  join('2026', '01', '01', `rollout-${stamp}-${id}.jsonl`)
function seed(name: string) {
  const source = join(paths.managedSessionsRoot, name)
  mkdirSync(dirname(source), { recursive: true })
  writeFileSync(source, '{}')
  return source
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codex-audit-'))
  paths = resolveCodexSessionBackfillPaths()
})
afterEach(() => {
  vi.resetAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('counts each lost publication and leaves the linked files retryable', async () => {
  seed(rollout('a'))
  seed(rollout('b', thread.replace('1111', '2222')))
  const fail = new Error('disk full')
  vi.mocked(appendFile).mockRejectedValueOnce(fail).mockRejectedValueOnce(fail)
  expect(await startCodexSessionBackfillInBackground()).toMatchObject({
    linkedFiles: 2,
    failedHealAuditRecords: 2
  })
  expect(existsSync(paths.markerPath)).toBe(false)
  expect(JSON.parse(readFileSync(paths.auditLogPath, 'utf8'))).toMatchObject({
    action: 'run-summary',
    failedHealAuditRecords: 2
  })
  expect(await startCodexSessionBackfillInBackground()).toMatchObject({
    skippedExistingFiles: 2,
    failedHealAuditRecords: 0
  })
  expect(readFileSync(paths.auditLogPath, 'utf8').match(/"action":"existing"/g)).toHaveLength(2)
})

it('recovers an abandoned buffer after a hardlink without a completion marker', async () => {
  const name = rollout('a')
  const source = seed(name)
  const target = join(paths.systemSessionsRoot, name)
  mkdirSync(dirname(target), { recursive: true })
  linkSync(source, target)
  const pass = await createCodexSessionBackfillAuditPass(paths.auditLogPath, true)
  await pass.recordPublished('hardlink', source, target)
  expect(existsSync(paths.auditLogPath)).toBe(false)
  await startCodexSessionBackfillInBackground()
  expect(readFileSync(paths.auditLogPath, 'utf8')).toContain('"action":"existing"')
  expect(existsSync(paths.markerPath)).toBe(true)
})

it('does not publish over an unreadable clean baseline', async () => {
  seed(rollout('a'))
  writeFileSync(
    paths.markerPath,
    JSON.stringify({
      version: 5,
      coverage: 'full',
      systemSessionsRoot: paths.systemSessionsRoot,
      baselineScannedFiles: 1
    })
  )
  vi.mocked(readFile).mockImplementationOnce(() => {
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  })
  await startCodexSessionBackfillInBackground()
  expect(existsSync(paths.systemSessionsRoot)).toBe(false)
  expect(await startCodexSessionBackfillInBackground()).toBeNull()
})

it.each([true, false])(
  'keeps the newest publication across a torn UTF-8 append (short first = %s)',
  async (shortFirst) => {
    const pass = await createCodexSessionBackfillAuditPass(paths.auditLogPath, true)
    const target = join(paths.systemSessionsRoot, rollout('a'))
    const latest = join(paths.systemSessionsRoot, rollout('b'))
    await pass.recordPublished('hardlink', 'first', target)
    await pass.recordDiagnostic({ action: 'failed', source: 'other', target }, null)
    await pass.recordPublished(
      'copy',
      '🌊',
      join(paths.systemSessionsRoot, rollout('c', thread.replace('1111', '2222')))
    )
    const attempts: string[] = []
    for (const short of [shortFirst, !shortFirst]) {
      vi.mocked(appendFile).mockImplementationOnce(async (_, data) => {
        const text = String(data)
        attempts.push(text)
        const bytes = Buffer.from(text)
        appendFileSync(
          paths.auditLogPath,
          short ? bytes.subarray(0, bytes.indexOf('🌊') + 2) : bytes
        )
        if (short || attempts.length === 1) {
          throw new Error('write failed')
        }
      })
    }
    await pass.recordPublished('hardlink', 'new', latest)
    await pass.flush()
    expect(attempts).toEqual([expect.stringContaining('🌊'), attempts[0]])
    expect(attempts[0]).not.toContain('failed')
    expect(attempts[0]).not.toContain('rollout-b-')
    const pending = await collectPendingHealThreads({
      ...paths,
      healLedgerPath: join(root, 'ledger'),
      healMarkerPath: join(root, 'heal')
    })
    expect(pending).toHaveLength(2)
    expect(pending.find((row) => row.threadId === thread)?.rolloutPath).toBe(latest)
  }
)

it('drains linked files without publishing a summary when traversal throws', async () => {
  const name = rollout('a')
  seed(name)
  const target = join(paths.systemSessionsRoot, name)
  await startCodexSessionBackfillInBackground({
    shouldStop: () => {
      if (existsSync(target)) {
        throw new Error('interrupted')
      }
      return false
    }
  })
  expect(JSON.parse(readFileSync(paths.auditLogPath, 'utf8'))).toMatchObject({
    action: 'hardlink',
    target
  })
  expect(existsSync(paths.markerPath)).toBe(false)
})

it('splits on serialized bytes and writes an oversized record alone', async () => {
  const pass = await createCodexSessionBackfillAuditPass(paths.auditLogPath, true)
  const source = '🌊'.repeat(17000)
  for (const [index, text] of [source, source, source + source, 'tail'].entries()) {
    await pass.recordPublished('copy', text, join(root, String(index)))
  }
  await pass.flush()
  const writes = vi.mocked(appendFile).mock.calls.map(([, data]) => JSON.parse(String(data)).source)
  expect(writes).toEqual([source, source, source + source, 'tail'])
})

it('backfills compressed-only rollouts once behind a baseline that skipped them', async () => {
  const compressed = `${rollout('a')}.zst`
  const twin = rollout('b', thread.replace('1111', '2222'))
  seed(compressed)
  seed(twin)
  seed(`${twin}.zst`)
  writeFileSync(
    paths.markerPath,
    JSON.stringify({
      version: 4,
      coverage: 'full',
      systemSessionsRoot: paths.systemSessionsRoot,
      baselineScannedFiles: 1
    })
  )
  const target = join(paths.systemSessionsRoot, compressed)
  expect(await startCodexSessionBackfillInBackground()).toMatchObject({ linkedFiles: 2 })
  expect(existsSync(target)).toBe(true)
  expect(existsSync(join(paths.systemSessionsRoot, twin))).toBe(true)
  expect(existsSync(join(paths.systemSessionsRoot, `${twin}.zst`))).toBe(false)
  const pending = await collectPendingHealThreads({
    ...paths,
    healLedgerPath: join(root, 'ledger'),
    healMarkerPath: join(root, 'heal')
  })
  expect(pending).toContainEqual(expect.objectContaining({ threadId: thread, rolloutPath: target }))
  expect(await startCodexSessionBackfillInBackground()).toBeNull()
})

it('settles a legacy baseline after one walk while launches arrive between passes', async () => {
  const names = Array.from({ length: 40 }, (_, index) => {
    const [month, day] = index < 31 ? ['01', index + 1] : ['02', index - 30]
    const id = thread.replace('000000000000', String(index).padStart(12, '0'))
    return join('2025', month, String(day).padStart(2, '0'), `rollout-${index}-${id}.jsonl.zst`)
  })
  names.forEach(seed)
  writeFileSync(
    paths.markerPath,
    JSON.stringify({
      version: 4,
      coverage: 'full',
      systemSessionsRoot: paths.systemSessionsRoot,
      baselineScannedFiles: 40
    })
  )
  const scanned: number[] = []
  for (let pass = 0; pass < 4; pass++) {
    markCodexSessionBackfillMarkerPending(paths.markerPath, paths.systemSessionsRoot)
    // A launch only requests a full replay when the baseline is no longer certified.
    expect(hasCompletedCodexSessionBackfillMarker(paths.markerPath, paths.systemSessionsRoot)).toBe(
      true
    )
    const summary = await startCodexSessionBackfillInBackground({
      boundedScan: true,
      ignoreCompletionMarker: true
    })
    scanned.push(summary?.scannedFiles ?? -1)
  }
  expect(scanned).toEqual([31, 11, 2, 2])
  expect(names.every((name) => existsSync(join(paths.systemSessionsRoot, name)))).toBe(true)
  expect(JSON.parse(readFileSync(paths.markerPath, 'utf8'))).toMatchObject({
    version: 5,
    coverage: 'full',
    compressedRolloutWalkOwed: false
  })
  expect(await startCodexSessionBackfillInBackground()).toBeNull()
})

it('publishes a rollout resumed after its compressed form was published', async () => {
  const name = rollout('a')
  const compressed = seed(`${name}.zst`)
  utimesSync(compressed, 1000, 1000)
  await backfillManagedCodexSessionsIntoSystemHome(paths)
  rmSync(compressed)
  const plain = seed(name)
  utimesSync(plain, 2000, 2000)
  expect(await backfillManagedCodexSessionsIntoSystemHome(paths)).toMatchObject({ linkedFiles: 1 })
  expect(existsSync(join(paths.systemSessionsRoot, name))).toBe(true)
})
