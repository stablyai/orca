import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { scanCodexUsageFiles } from './scanner'

let fakeHomeDir: string
let userDataDir: string
const previousUserDataPath = process.env.ORCA_USER_DATA_PATH

beforeEach(() => {
  fakeHomeDir = mkdtempSync(join(tmpdir(), 'orca-codex-scan-memory-home-'))
  userDataDir = mkdtempSync(join(tmpdir(), 'orca-codex-scan-memory-user-data-'))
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

function writeRollout(fileName: string, content: string): string {
  const dirPath = join(fakeHomeDir, '.codex', 'sessions', '2026', '12', '01')
  mkdirSync(dirPath, { recursive: true })
  const filePath = join(dirPath, `${fileName}.jsonl`)
  writeFileSync(filePath, content)
  return filePath
}

const ROLLOUT_NAME = 'rollout-2026-12-01T12-00-00-0199a000-0000-7000-8000-000000000001'
const SESSION_META = `${JSON.stringify({
  type: 'session_meta',
  payload: { id: 'scan-memory', cwd: join(tmpdir(), 'orca-scan-memory-repo') }
})}\n`

it('reuses unchanged records in place, releases caller references, and keeps totals stable across appended rollouts', async () => {
  const firstContent = SESSION_META + usageRecord('2026-12-01T12:00:00.000Z', 30, 30)
  const rolloutPath = writeRollout(ROLLOUT_NAME, firstContent)

  const cold = await scanCodexUsageFiles([], [])
  expect(cold.allSourcesUnchanged).toBe(false)
  expect(cold.dailyAggregates.map((day) => [day.day, day.totalTokens])).toEqual([
    ['2026-12-01', 30]
  ])

  const stableRecord = cold.processedFiles[0]
  const callerOwned = cold.processedFiles

  const reused = await scanCodexUsageFiles([], callerOwned)
  // A warm scan hands back the very same record objects instead of reparsing.
  expect(reused.allSourcesUnchanged).toBe(true)
  expect(reused.processedFiles[0]).toBe(stableRecord)
  // The caller's array is released in place so a scan never holds two copies.
  expect(callerOwned.length).toBe(0)

  const appended = await scanCodexUsageFiles([], reused.processedFiles, undefined)
  writeFileSync(rolloutPath, firstContent + usageRecord('2026-12-01T12:05:00.000Z', 12, 42))
  const grown = await scanCodexUsageFiles([], appended.processedFiles)
  expect(grown.allSourcesUnchanged).toBe(false)
  expect(grown.dailyAggregates.map((day) => [day.day, day.totalTokens])).toEqual([
    ['2026-12-01', 42]
  ])
  expect(grown.processedFiles[0]).not.toBe(stableRecord)
})
