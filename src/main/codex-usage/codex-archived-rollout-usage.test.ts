import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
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
import type { CodexUsagePersistedFile } from './types'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { getCodexSessionDirectories } from './codex-session-file-discovery'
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
