import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let tempRoot = ''
let managedHome = ''
let systemHome = ''
let userDataPath = ''

vi.mock('../codex/configuration/homes/codex-home-paths', () => ({
  getOrcaManagedCodexHomePath: () => managedHome,
  getSystemCodexHomePath: () => systemHome,
  getOrcaUserDataPath: () => userDataPath
}))

vi.mock('../codex-accounts/managed-homes/guest-codex-account-homes', () => ({
  listGuestCodexAccountHomes: () => []
}))

import { getCodexSessionDirectories, listCodexSessionFiles } from './codex-session-file-discovery'
import { scanCodexUsageFiles } from './scanner'

const CWD = '/repo/worktree'
const DAY = ['2026', '12', '14'] as const

function rolloutContent(threadId: string, cwd: string): string {
  const lines = [
    {
      timestamp: '2026-12-14T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: threadId, cwd }
    },
    {
      timestamp: '2026-12-14T10:00:01.000Z',
      type: 'turn_context',
      payload: { turn_id: `turn-${threadId}-1`, cwd, model: 'gpt-5' }
    },
    {
      timestamp: '2026-12-14T10:00:02.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 120,
            cached_input_tokens: 20,
            output_tokens: 30,
            reasoning_output_tokens: 10,
            total_tokens: 150
          },
          last_token_usage: {
            input_tokens: 120,
            cached_input_tokens: 20,
            output_tokens: 30,
            reasoning_output_tokens: 10,
            total_tokens: 150
          }
        }
      }
    },
    {
      timestamp: '2026-12-14T10:00:03.000Z',
      type: 'turn_context',
      payload: { turn_id: `turn-${threadId}-2`, cwd, model: 'gpt-5' }
    },
    {
      timestamp: '2026-12-14T10:00:04.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 320,
            cached_input_tokens: 40,
            output_tokens: 70,
            reasoning_output_tokens: 20,
            total_tokens: 390
          },
          last_token_usage: {
            input_tokens: 200,
            cached_input_tokens: 20,
            output_tokens: 40,
            reasoning_output_tokens: 10,
            total_tokens: 240
          }
        }
      }
    }
  ]
  return `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`
}

function expectSingleSessionTotal(
  scan: Awaited<ReturnType<typeof scanCodexUsageFiles>>,
  sessionId: string
): void {
  expect(scan.sessions).toHaveLength(1)
  expect(scan.sessions[0]).toMatchObject({
    sessionId,
    eventCount: 2,
    totalInputTokens: 320,
    totalCachedInputTokens: 40,
    totalOutputTokens: 70,
    totalReasoningOutputTokens: 20,
    totalTokens: 390
  })
  expect(scan.dailyAggregates.reduce((sum, row) => sum + row.totalTokens, 0)).toBe(390)
  expect(scan.dailyAggregates.reduce((sum, row) => sum + row.eventCount, 0)).toBe(2)
}

function writeRollout(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'orca-codex-usage-archived-'))
  managedHome = join(tempRoot, 'managed-home')
  systemHome = join(tempRoot, 'system-home')
  userDataPath = join(tempRoot, 'user-data')
  for (const home of [managedHome, systemHome]) {
    mkdirSync(join(home, 'sessions', ...DAY), { recursive: true })
    mkdirSync(join(home, 'archived_sessions'), { recursive: true })
  }
})

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true })
  tempRoot = ''
})

describe('Codex usage with archived rollouts', () => {
  it('keeps totals and per-event counts stable across archive and restore', async () => {
    const fileName = 'rollout-2026-12-14T10-00-00-thread-arch-1.jsonl'
    const activePath = join(managedHome, 'sessions', ...DAY, fileName)
    const archivedPath = join(managedHome, 'archived_sessions', fileName)
    writeRollout(activePath, rolloutContent('thread-arch-1', CWD))

    expect(getCodexSessionDirectories()).toEqual(
      expect.arrayContaining([
        join(managedHome, 'archived_sessions'),
        join(systemHome, 'archived_sessions')
      ])
    )

    const initial = await scanCodexUsageFiles([], [])
    expectSingleSessionTotal(initial, 'thread-arch-1')

    renameSync(activePath, archivedPath)
    expect(await listCodexSessionFiles()).toContain(archivedPath)

    const archived = await scanCodexUsageFiles([], initial.processedFiles)
    expectSingleSessionTotal(archived, 'thread-arch-1')

    renameSync(archivedPath, activePath)
    const restored = await scanCodexUsageFiles([], archived.processedFiles)
    expectSingleSessionTotal(restored, 'thread-arch-1')
  })

  it('parses compressed archived rollouts once even while a plain copy is still visible', async () => {
    const fileName = 'rollout-2026-12-14T10-00-00-thread-zst-1.jsonl'
    const activePath = join(systemHome, 'sessions', ...DAY, fileName)
    const archivedPath = join(systemHome, 'archived_sessions', `${fileName}.zst`)
    const content = rolloutContent('thread-zst-1', CWD)
    writeRollout(activePath, content)
    writeRollout(archivedPath, zstdCompressSync(Buffer.from(content)))

    expect(await listCodexSessionFiles()).toContain(archivedPath)

    const bothVisible = await scanCodexUsageFiles([], [])
    expectSingleSessionTotal(bothVisible, 'thread-zst-1')

    rmSync(activePath)
    const compressedOnly = await scanCodexUsageFiles([], bothVisible.processedFiles)
    expectSingleSessionTotal(compressedOnly, 'thread-zst-1')
  })

  it('tolerates a rollout archived between discovery and stat without dropping tokens', async () => {
    const fileName = 'rollout-2026-12-14T10-00-00-thread-race-1.jsonl'
    const activePath = join(systemHome, 'sessions', ...DAY, fileName)
    const archivedPath = join(systemHome, 'archived_sessions', fileName)
    const content = rolloutContent('thread-race-1', CWD)
    writeRollout(activePath, content)

    const initial = await scanCodexUsageFiles([], [])
    expectSingleSessionTotal(initial, 'thread-race-1')

    // Both roots are listed before the active copy disappears during the scan; the changed size forces a parse.
    const updated = `${content}\n`
    writeFileSync(activePath, updated)
    writeFileSync(archivedPath, updated)
    let moved = false
    const raced = await scanCodexUsageFiles([], initial.processedFiles, () => {
      if (!moved) {
        moved = true
        rmSync(activePath, { force: true })
      }
    })
    expectSingleSessionTotal(raced, 'thread-race-1')
  })

  it('discovers archived rollouts under owned account homes', async () => {
    const accountHome = join(userDataPath, 'codex-accounts', 'account-1', 'home')
    mkdirSync(join(accountHome, 'archived_sessions'), { recursive: true })
    writeFileSync(join(accountHome, '.orca-managed-home'), 'account-1')
    writeRollout(
      join(accountHome, 'archived_sessions', 'rollout-2026-12-14T10-00-00-thread-acct-1.jsonl'),
      rolloutContent('thread-acct-1', CWD)
    )

    expect(getCodexSessionDirectories()).toContain(join(accountHome, 'archived_sessions'))
    const scan = await scanCodexUsageFiles([], [])
    expectSingleSessionTotal(scan, 'thread-acct-1')
  })
})
