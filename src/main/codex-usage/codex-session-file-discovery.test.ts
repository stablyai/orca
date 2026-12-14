import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
      payload: { turn_id: `turn-${threadId}`, cwd, model: 'gpt-5' }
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
    }
  ]
  return `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`
}

function setupTempHomes(): void {
  tempRoot = mkdtempSync(join(tmpdir(), 'orca-codex-usage-archived-'))
  managedHome = join(tempRoot, 'managed-codex-home')
  systemHome = join(tempRoot, 'system-codex-home')
  userDataPath = join(tempRoot, 'user-data')
  mkdirSync(join(managedHome, 'sessions', '2026', '12', '14'), { recursive: true })
  mkdirSync(join(managedHome, 'archived_sessions'), { recursive: true })
  mkdirSync(join(systemHome, 'sessions', '2026', '12', '14'), { recursive: true })
  mkdirSync(join(systemHome, 'archived_sessions'), { recursive: true })
}

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = ''
  }
})

describe('Codex usage discovery and scanning with archived_sessions', () => {
  it('includes archived_sessions roots and counts archived rollouts', async () => {
    setupTempHomes()
    const archivedPath = join(
      systemHome,
      'archived_sessions',
      'rollout-2026-12-14T10-00-00-thread-arch-1.jsonl'
    )
    writeFileSync(archivedPath, rolloutContent('thread-arch-1', '/repo/worktree'))

    const dirs = getCodexSessionDirectories()
    expect(dirs).toContain(join(managedHome, 'archived_sessions'))
    expect(dirs).toContain(join(systemHome, 'archived_sessions'))

    const files = await listCodexSessionFiles()
    expect(files).toContain(archivedPath)

    const scan = await scanCodexUsageFiles([], [])
    expect(scan.sessions).toHaveLength(1)
    expect(scan.sessions[0]).toMatchObject({
      sessionId: 'thread-arch-1',
      totalInputTokens: 120,
      totalOutputTokens: 30,
      totalTokens: 150
    })
  })

  it('does not double count when a rollout moves from sessions to archived_sessions between scans', async () => {
    setupTempHomes()
    const fileName = 'rollout-2026-12-14T10-00-00-thread-move-1.jsonl'
    const activePath = join(systemHome, 'sessions', '2026', '12', '14', fileName)
    const archivedPath = join(systemHome, 'archived_sessions', fileName)
    writeFileSync(activePath, rolloutContent('thread-move-1', '/repo/worktree'))

    const first = await scanCodexUsageFiles([], [])
    expect(first.sessions).toHaveLength(1)
    expect(first.sessions[0].totalTokens).toBe(150)

    renameSync(activePath, archivedPath)

    const second = await scanCodexUsageFiles([], first.processedFiles)
    expect(second.sessions).toHaveLength(1)
    expect(second.sessions[0]).toMatchObject({
      sessionId: 'thread-move-1',
      totalInputTokens: 120,
      totalOutputTokens: 30,
      totalTokens: 150
    })
    expect(second.dailyAggregates.reduce((sum, row) => sum + row.totalTokens, 0)).toBe(150)
  })

  it('does not double count when the same rollout exists in both sessions and archived_sessions', async () => {
    setupTempHomes()
    const fileName = 'rollout-2026-12-14T10-00-00-thread-dup-1.jsonl'
    const content = rolloutContent('thread-dup-1', '/repo/worktree')
    writeFileSync(join(systemHome, 'sessions', '2026', '12', '14', fileName), content)
    writeFileSync(join(systemHome, 'archived_sessions', fileName), content)

    const scan = await scanCodexUsageFiles([], [])
    expect(scan.sessions).toHaveLength(1)
    expect(scan.sessions[0].totalTokens).toBe(150)
    expect(scan.dailyAggregates.reduce((sum, row) => sum + row.totalTokens, 0)).toBe(150)
  })

  it('survives a rollout moving from sessions to archived_sessions mid-scan without losing or double counting tokens', async () => {
    setupTempHomes()
    const fileName = 'rollout-2026-12-14T10-00-00-thread-race-1.jsonl'
    const activePath = join(systemHome, 'sessions', '2026', '12', '14', fileName)
    const archivedPath = join(systemHome, 'archived_sessions', fileName)
    writeFileSync(activePath, rolloutContent('thread-race-1', '/repo/worktree'))
    const first = await scanCodexUsageFiles([], [])
    expect(first.sessions[0].totalTokens).toBe(150)

    // Simulate archived copy already present when discovery ran, then active copy unlinked mid-scan.
    writeFileSync(archivedPath, rolloutContent('thread-race-1', '/repo/worktree'))
    let moved = false
    const second = await scanCodexUsageFiles([], first.processedFiles, () => {
      if (!moved) {
        moved = true
        rmSync(activePath, { force: true })
      }
    })
    expect(second.sessions).toHaveLength(1)
    expect(second.sessions[0].totalTokens).toBe(150)
    expect(second.dailyAggregates.reduce((sum, row) => sum + row.totalTokens, 0)).toBe(150)
  })
})
