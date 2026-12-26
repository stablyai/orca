import type * as Fs from 'node:fs/promises'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { collectPendingHealThreads } from '../index/codex-session-index-heal-state'
import {
  resolveCodexSessionBackfillPaths,
  startCodexSessionBackfillInBackground
} from './codex-session-backfill'
import { createCodexSessionBackfillAuditPass } from './codex-session-backfill-audit-pass'

vi.mock('../../app-server/codex-app-server-session', () => ({}))
vi.mock('../../configuration/homes/codex-home-paths', () => ({
  resolveOrcaManagedCodexHomePath: () => join(root, 'managed'),
  getOrcaManagedCodexHomePath: () => join(root, 'managed'),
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
