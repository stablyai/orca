import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import type { CodexUsagePersistedFile, CodexUsagePersistedState } from './types'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { MIN_RESUMABLE_PREFIX_BYTES } from './codex-rollout-resume-state'
import { getCodexSessionDirectories } from './codex-session-file-discovery'
import { estimateCostUsd } from './codex-usage-cost-estimate'
import { CODEX_USAGE_SCHEMA_VERSION } from './codex-usage-provider'
import { buildBreakdown } from './codex-usage-rollup-projections'
import { buildRecentSessions } from './codex-usage-session-rows'
import { scanCodexUsageFiles } from './scanner'

let fakeHomeDir: string
let userDataDir: string
const previousUserDataPath = process.env.ORCA_USER_DATA_PATH

beforeEach(() => {
  fakeHomeDir = mkdtempSync(join(tmpdir(), 'orca-codex-archive-home-'))
  userDataDir = mkdtempSync(join(tmpdir(), 'orca-codex-archive-user-data-'))
  process.env.ORCA_USER_DATA_PATH = userDataDir
  homedirMock.mockReturnValue(fakeHomeDir)
})

afterEach(() => {
  rmSync(fakeHomeDir, { recursive: true, force: true })
  rmSync(userDataDir, { recursive: true, force: true })
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
})

function usageRecord(timestamp: string, inputTokens: number, totalInputTokens: number): string {
  const usage = (tokens: number) => ({
    input_tokens: tokens,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: tokens
  })
  return `${JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        model: 'gpt-5-codex',
        last_token_usage: usage(inputTokens),
        total_token_usage: usage(totalInputTokens)
      }
    }
  })}\n`
}

it('keeps Codex usage totals stable when a rollout is archived and restored', async () => {
  const codexHome = join(fakeHomeDir, '.codex')
  const rolloutName = 'rollout-2026-12-01T12-00-00-0199a000-0000-7000-8000-000000000001.jsonl'
  const activePath = join(codexHome, 'sessions', '2026', '12', '01', rolloutName)
  const archivedPath = join(codexHome, 'archived_sessions', rolloutName)
  mkdirSync(join(codexHome, 'sessions', '2026', '12', '01'), { recursive: true })
  mkdirSync(join(codexHome, 'archived_sessions'), { recursive: true })
  writeFileSync(
    activePath,
    [
      `${JSON.stringify({
        type: 'session_meta',
        payload: { id: 'archived-session', cwd: join(fakeHomeDir, 'repo') }
      })}\n`,
      usageRecord('2026-12-01T12:00:00.000Z', 30, 30),
      usageRecord('2026-12-01T12:05:00.000Z', 12, 42)
    ].join('')
  )

  let previous: CodexUsagePersistedFile[] = []
  const scanTotals = async () => {
    const result = await scanCodexUsageFiles([], previous)
    previous = result.processedFiles
    return result.dailyAggregates.map((day) => [day.day, day.totalTokens, day.eventCount])
  }
  const expected = [['2026-12-01', 42, 2]]

  expect(await scanTotals()).toEqual(expected)
  renameSync(activePath, archivedPath)
  expect(await scanTotals()).toEqual(expected)
  // Both copies can be visible mid-move; each usage event still counts once.
  copyFileSync(archivedPath, activePath)
  expect(await scanTotals()).toEqual(expected)
  rmSync(archivedPath)
  expect(await scanTotals()).toEqual(expected)
})

it('keeps Codex usage totals stable when an archived rollout is compressed to .jsonl.zst', async () => {
  const codexHome = join(fakeHomeDir, '.codex')
  const rolloutName = 'rollout-2026-12-01T12-00-00-0199a000-0000-7000-8000-000000000001.jsonl'
  const activePath = join(codexHome, 'sessions', '2026', '12', '01', rolloutName)
  const compressedPath = join(codexHome, 'archived_sessions', `${rolloutName}.zst`)
  const corruptPath = join(
    codexHome,
    'archived_sessions',
    'rollout-2026-12-02T12-00-00-0199a000-0000-7000-8000-000000000002.jsonl.zst'
  )
  const content = [
    `${JSON.stringify({
      type: 'session_meta',
      payload: { id: 'compressed-session', cwd: join(fakeHomeDir, 'repo') }
    })}\n`,
    usageRecord('2026-12-01T12:00:00.000Z', 30, 30),
    usageRecord('2026-12-01T12:05:00.000Z', 12, 42)
  ].join('')
  mkdirSync(join(codexHome, 'sessions', '2026', '12', '01'), { recursive: true })
  mkdirSync(join(codexHome, 'archived_sessions'), { recursive: true })
  writeFileSync(activePath, content)

  let previous: CodexUsagePersistedFile[] = []
  const scanTotals = async () => {
    const result = await scanCodexUsageFiles([], previous)
    previous = result.processedFiles
    return result.dailyAggregates.map((day) => [day.day, day.totalTokens, day.eventCount])
  }
  const expected = [['2026-12-01', 42, 2]]

  expect(await scanTotals()).toEqual(expected)
  writeFileSync(compressedPath, zstdCompressSync(Buffer.from(content)))
  // Both plain and compressed copies can be visible mid-archive; each event counts once.
  expect(await scanTotals()).toEqual(expected)
  rmSync(activePath)
  expect(await scanTotals()).toEqual(expected)
  // Corrupt archives do not break scans.
  writeFileSync(corruptPath, Buffer.from('not-a-valid-zstd-frame'))
  expect(await scanTotals()).toEqual(expected)
})

it('prices cache writes and Fast turns, also when a scan continues in the middle of a rollout', async () => {
  const sessionsDir = join(fakeHomeDir, '.codex', 'sessions', '2026', '12', '01')
  const rollout = join(sessionsDir, 'rollout-2026-12-01T12-00-00-fast.jsonl')
  const record = (type: string, payload: Record<string, unknown>) =>
    `${JSON.stringify({ timestamp: '2026-12-01T12:00:00.000Z', type, payload })}\n`
  const turn = (turnId: string, turnCount: number) => {
    const usage = (count: number) => ({
      input_tokens: 100_000 * count,
      cached_input_tokens: 60_000 * count,
      cache_write_input_tokens: 30_000 * count,
      output_tokens: 1_000 * count,
      total_tokens: 101_000 * count
    })
    const info = { last_token_usage: usage(1), total_token_usage: usage(turnCount) }
    return (
      record('turn_context', { turn_id: turnId, model: 'gpt-6.3-astra', cwd: fakeHomeDir }) +
      record('event_msg', { type: 'token_count', info })
    )
  }
  mkdirSync(sessionsDir, { recursive: true })
  writeFileSync(
    rollout,
    record('session_meta', { id: 'fast', notes: 'x'.repeat(MIN_RESUMABLE_PREFIX_BYTES) }) +
      turn('standard-turn', 1) +
      record('event_msg', {
        type: 'thread_settings_applied',
        thread_settings: { service_tier: 'priority' }
      })
  )
  const firstScan = await scanCodexUsageFiles([], [])
  appendFileSync(rollout, turn('fast-turn', 2))
  const scan = await scanCodexUsageFiles([], firstScan.processedFiles)

  const standardCost = (10_000 * 8 + 30_000 * 10 + 60_000 * 0.4 + 1_000 * 40) / 1_000_000
  expect(scan.dailyAggregates.map((row) => estimateCostUsd(row.model, row))).toEqual([
    expect.closeTo(standardCost, 10),
    expect.closeTo(standardCost * 2, 10)
  ])

  const state: CodexUsagePersistedState = {
    schemaVersion: CODEX_USAGE_SCHEMA_VERSION,
    worktreeFingerprint: null,
    ...scan,
    scanState: {
      enabled: true,
      lastScanStartedAt: null,
      lastScanCompletedAt: null,
      lastScanError: null
    }
  }
  expect(buildBreakdown(state, 'all', 'all', 'model')).toMatchObject([
    {
      label: 'gpt-6.3-astra',
      sessions: 1,
      estimatedCostUsd: expect.closeTo(standardCost * 3, 10)
    }
  ])
  expect(buildRecentSessions(state, 'all', 'all')).toMatchObject([{ model: 'gpt-6.3-astra' }])
})

it('scans archived roots only where they are real directories', () => {
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  const systemArchived = join(fakeHomeDir, '.codex', 'archived_sessions')
  mkdirSync(systemArchived, { recursive: true })
  const accountHome = join(userDataDir, 'codex-accounts', 'acct-1', 'home')
  mkdirSync(join(accountHome, 'archived_sessions'), { recursive: true })
  writeFileSync(join(accountHome, '.orca-managed-home'), 'acct-1\n')
  const linkedHome = join(userDataDir, 'codex-accounts', 'acct-2', 'home')
  mkdirSync(linkedHome, { recursive: true })
  writeFileSync(join(linkedHome, '.orca-managed-home'), 'acct-2\n')
  symlinkSync(systemArchived, join(linkedHome, 'archived_sessions'), linkType)

  const directories = getCodexSessionDirectories()
  expect(directories).toContain(systemArchived)
  expect(directories).toContain(join(accountHome, 'archived_sessions'))
  expect(directories).not.toContain(join(linkedHome, 'archived_sessions'))
})
