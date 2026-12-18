import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import type * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readCodexSessionBackfillAuditCoverage } from '../backfill/codex-session-backfill-audit'
import { auditCoverageCache, healCache } from '../rollouts/codex-session-ledger-cache'
import { forEachCodexSessionLedgerRecord } from '../rollouts/codex-session-ledger-stream'
import {
  runCodexSessionIndexHeal,
  type CodexSessionIndexHealOptions
} from './codex-session-index-heal'
import {
  collectPendingHealThreads,
  type CodexSessionIndexHealPaths
} from './codex-session-index-heal-state'

vi.mock(import('../rollouts/codex-session-ledger-stream'), async (load) => {
  const stream = await load()
  return {
    ...stream,
    forEachCodexSessionLedgerRecord: vi.fn(stream.forEachCodexSessionLedgerRecord)
  }
})

const ledgerWrites = vi.hoisted(() => ({ appends: 0, fail: false }))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof Fs>()
  return {
    ...fs,
    appendFile: async (...args: Parameters<typeof fs.appendFile>) => {
      ledgerWrites.appends += 1
      if (ledgerWrites.fail) {
        throw new Error('ledger write failed')
      }
      return fs.appendFile(...args)
    }
  }
})

let root: string | undefined
afterEach(() => {
  auditCoverageCache.reset()
  healCache.reset()
  Object.assign(ledgerWrites, { appends: 0, fail: false })
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function createHealFixture(threadCount: number): CodexSessionIndexHealPaths {
  root = mkdtempSync(join(tmpdir(), 'orca-index-heal-'))
  const systemSessionsRoot = join(root, 'codex', 'sessions')
  const stateDir = join(root, 'backfill-state')
  mkdirSync(systemSessionsRoot, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  const paths = {
    auditLogPath: join(stateDir, 'audit.jsonl'),
    systemSessionsRoot,
    healLedgerPath: join(stateDir, 'index-heal-ledger.jsonl'),
    healMarkerPath: join(stateDir, 'index-heal-complete.json')
  }
  const audit = Array.from({ length: threadCount }, (_, index) => {
    const threadId = `0199a1b2-c3d4-7e5f-8a9b-${index.toString(16).padStart(12, '0')}`
    const target = join(systemSessionsRoot, `rollout-2025-01-01T10-00-00-${threadId}.jsonl`)
    return JSON.stringify({ action: 'hardlink', target, recordId: `record-${index}` })
  })
  writeFileSync(paths.auditLogPath, `${audit.join('\n')}\n`)
  return paths
}

const fakeAppServer: CodexSessionIndexHealOptions = {
  interBatchDelayMs: 0,
  readIndexedThreads: async () => ({ kind: 'missing' }),
  buildInvocation: (_codexHomePath, timeoutMs) => ({
    command: 'codex',
    args: [],
    cliPath: null,
    timeoutMs
  }),
  runSession: async (_invocation, body) =>
    body({ request: async () => undefined, notify: () => undefined })
}

// Guards #60849: one sync ledger append per thread froze main for seconds under antivirus scans.
it('records each heal batch with one async ledger append', async () => {
  const paths = createHealFixture(600)

  const summary = await runCodexSessionIndexHeal(paths, fakeAppServer)

  expect(summary).toMatchObject({ outcome: 'completed', healedThreads: 600 })
  expect(ledgerWrites.appends).toBe(3)
  // The reader must recognize every record the writer produced, or the next launch re-heals them.
  expect(await collectPendingHealThreads(paths)).toEqual([])
})

it('stops after a failed ledger append without certifying the pass', async () => {
  const paths = createHealFixture(600)
  ledgerWrites.fail = true

  const summary = await runCodexSessionIndexHeal(paths, fakeAppServer)

  expect(summary.outcome).toBe('aborted')
  expect(ledgerWrites.appends).toBe(1)
  expect(existsSync(paths.healMarkerPath)).toBe(false)
  expect(await collectPendingHealThreads(paths)).toHaveLength(600)
})

const first = '0199a1b2-c3d4-7e5f-8a9b-000000000000'
const second = '0199a1b2-c3d4-7e5f-8a9b-000000000001'
const scan = vi.mocked(forEachCodexSessionLedgerRecord)

function audit(home: string, threadId: string, recordId?: string) {
  return `${JSON.stringify({
    action: 'existing',
    target: join(home, `rollout-stamp-${threadId}.jsonl`),
    recordId,
    fileEventId: recordId
  })}\n`
}

function outcome(home: string, auditRecordId?: string) {
  return `${JSON.stringify({
    v: 3,
    systemSessionsRoot: home,
    threadId: first.toUpperCase(),
    auditRecordId,
    outcome: 'missing'
  })}\n`
}

function largeLedger() {
  const paths = createHealFixture(0)
  writeFileSync(paths.auditLogPath, '{}\n'.repeat(22000))
  writeFileSync(paths.healLedgerPath, '{}\n')
  return paths
}

it('folds just the new bytes and replays equal stamps when an earlier event settles', async () => {
  const paths = largeLedger()
  const { systemSessionsRoot: home, auditLogPath: a, healLedgerPath: h } = paths
  appendFileSync(a, audit(home, first, 'A') + audit(home, second, 'B'))
  const ids = async () => (await collectPendingHealThreads(paths)).map((row) => row.auditRecordId)
  expect(await ids()).toEqual(['A', 'B'])
  const offset = statSync(a).size
  const tail = audit(home, first, 'C')
  appendFileSync(a, tail)
  scan.mockClear()
  expect(await ids()).toEqual(['C', 'B'])
  expect(
    scan.mock.calls.map(([, , options]) => [options?.range?.start, options?.range?.end])
  ).toEqual([
    [3, 3],
    [offset, offset + Buffer.byteLength(tail)]
  ])
  appendFileSync(h, outcome(home, 'A'))
  expect(await ids()).toEqual(['B', 'C'])
  appendFileSync(h, outcome(home, 'C'))
  expect(await ids()).toEqual(['B'])
  writeFileSync(h, '{}\n')
  expect(await ids()).toEqual(['C', 'B'])
})

it('keeps empty outcome IDs distinct from legacy IDs and scopes nested homes', async () => {
  const paths = largeLedger()
  const nested = join(paths.systemSessionsRoot, 'nested')
  appendFileSync(paths.auditLogPath, audit(nested, first))
  const read = (systemSessionsRoot = paths.systemSessionsRoot) =>
    collectPendingHealThreads({ ...paths, systemSessionsRoot })
  expect(await read()).toHaveLength(1)
  appendFileSync(paths.healLedgerPath, outcome(paths.systemSessionsRoot, ''))
  expect(await read()).toHaveLength(1)
  appendFileSync(paths.healLedgerPath, outcome(paths.systemSessionsRoot))
  expect(await read()).toHaveLength(0)
  expect(await read(nested)).toHaveLength(1)
})

it('does not promote a mid-read append into the folded offset', async () => {
  const paths = largeLedger()
  const { auditLogPath: a, systemSessionsRoot: home } = paths
  await collectPendingHealThreads(paths)
  appendFileSync(a, audit(home, first, 'A'))
  const read = scan.getMockImplementation()!
  scan.mockImplementationOnce(read).mockImplementationOnce(async (...args) => {
    await read(...args)
    appendFileSync(a, audit(home, second, 'B'))
  })
  expect(await collectPendingHealThreads(paths)).toHaveLength(2)
  expect(await collectPendingHealThreads(paths)).toHaveLength(2)
})

it('retains borrowed coverage across replacement and never caches a torn UTF-8 tail', async () => {
  const { auditLogPath: a, systemSessionsRoot: home } = largeLedger()
  const initial = audit(home, first, 'A')
  appendFileSync(a, initial)
  const held = await readCodexSessionBackfillAuditCoverage(a)
  const replacement = `${a}.new`
  writeFileSync(replacement, '{}\n'.repeat(22000) + audit(home, first, 'B'))
  renameSync(replacement, a)
  const current = await readCodexSessionBackfillAuditCoverage(a)
  expect([...current.value.fileEventIds]).toEqual(['B'])
  expect([...held.value.fileEventIds]).toEqual(['A'])
  expect(current.release).toBeUndefined()
  held.release?.()
  const replaced = await readCodexSessionBackfillAuditCoverage(a)
  expect([...replaced.value.fileEventIds]).toEqual(['B'])
  replaced.release?.()
  const partial = Buffer.from(audit(home, second, '🌊'))
  const cut = partial.indexOf('🌊') + 2
  appendFileSync(a, partial.subarray(0, cut))
  const torn = await readCodexSessionBackfillAuditCoverage(a)
  expect([...torn.value.fileEventIds]).toEqual(['B'])
  expect(torn.release).toBeUndefined()
  appendFileSync(a, partial.subarray(cut))
  const final = await readCodexSessionBackfillAuditCoverage(a)
  expect([...final.value.fileEventIds]).toEqual(['B', '🌊'])
  final.release?.()
})

it('falls back without caching when both bounded reads race with appends', async () => {
  const { auditLogPath: a, systemSessionsRoot: home } = largeLedger()
  const initial = await readCodexSessionBackfillAuditCoverage(a)
  initial.release?.()
  const read = scan.getMockImplementation()!
  for (const id of ['A', 'B']) {
    scan.mockImplementationOnce(async (...args) => {
      await read(...args)
      appendFileSync(a, audit(home, first, id))
    })
  }
  const final = await readCodexSessionBackfillAuditCoverage(a)
  expect([...final.value.fileEventIds]).toEqual(['A', 'B'])
  expect(final.release).toBeUndefined()
})

it('expires idle coverage and fences a stale release after reset', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const { auditLogPath: a, systemSessionsRoot: home } = largeLedger()
    const old = await readCodexSessionBackfillAuditCoverage(a)
    auditCoverageCache.reset()
    appendFileSync(a, audit(home, first, 'A'))
    const latest = await readCodexSessionBackfillAuditCoverage(a)
    latest.release?.()
    old.release?.()
    const offset = statSync(a).size
    appendFileSync(a, audit(home, second, 'B'))
    const tail = await readCodexSessionBackfillAuditCoverage(a)
    expect(scan.mock.lastCall?.[2]?.range?.start).toBe(offset)
    expect([...tail.value.fileEventIds]).toEqual(['A', 'B'])
    tail.release?.()
    vi.advanceTimersByTime(300000)
    const expired = await readCodexSessionBackfillAuditCoverage(a)
    expect(scan.mock.lastCall?.[2]?.range?.start).toBe(0)
    expired.release?.()
  } finally {
    vi.useRealTimers()
  }
})
