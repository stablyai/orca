import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { auditCoverageCache, healCache } from '../rollouts/codex-session-ledger-cache'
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
