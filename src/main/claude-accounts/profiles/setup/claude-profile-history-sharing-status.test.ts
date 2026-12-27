import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { shareClaudeProfileHistory } from './claude-profile-history'
import { separateClaudeProfileHistory } from './claude-profile-history-separation'
import { readClaudeHistorySharingStatus } from './claude-profile-history-sharing-status'

// Windows cannot make a folder unreadable with a mode, so a folder named `locked` refuses.
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>()
  const readdir = (path: string, options: { withFileTypes: true }) =>
    basename(path) === 'locked' ? Promise.reject(new Error('EACCES')) : real.readdir(path, options)
  return { ...real, readdir }
})

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('tells a finished transfer from one that left conversations in the account folder', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-sharing-status-'))
  const shared = join(root, '.claude')
  const profileHome = join(root, 'claude-profiles', 'a1', 'home')
  const own = join(profileHome, 'projects', 'bucket')
  mkdirSync(own, { recursive: true })
  mkdirSync(join(shared, 'projects', 'bucket'), { recursive: true })
  writeFileSync(join(own, 'moves.jsonl'), 'own')
  writeFileSync(join(own, 'conflict.jsonl'), 'own')
  writeFileSync(join(shared, 'projects', 'bucket', 'conflict.jsonl'), 'shared')
  const status = () => readClaudeHistorySharingStatus(profileHome, shared)
  expect(await status()).toBe('not-shared')

  await shareClaudeProfileHistory({ profileHome, userHome: root })
  expect(await status()).toBe('partly-shared')

  rmSync(join(shared, 'projects', 'bucket', 'conflict.jsonl'))
  await shareClaudeProfileHistory({ profileHome, userHome: root })
  expect(await status()).toBe('shared')
})

it('later shares a version set aside in its own folder after repeated separations', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-sharing-versions-'))
  const shared = join(root, '.claude')
  const profileHome = join(root, 'claude-profiles', 'a1', 'home')
  const args = { profileHome, userHome: root }
  const own = join(profileHome, 'projects', 'chat.jsonl')
  const joined = join(shared, 'projects', 'chat.jsonl')
  mkdirSync(join(profileHome, 'projects'), { recursive: true })
  mkdirSync(join(shared, 'projects'), { recursive: true })
  writeFileSync(joined, 'shared')
  writeFileSync(own, 'first')
  await shareClaudeProfileHistory(args)
  await separateClaudeProfileHistory(args)
  writeFileSync(own, 'second')
  await shareClaudeProfileHistory(args)

  rmSync(joined)
  await shareClaudeProfileHistory(args)
  expect(readFileSync(joined, 'utf8')).toBe('first')
  expect(await readClaudeHistorySharingStatus(profileHome, shared)).toBe('partly-shared')
  rmSync(joined)
  await shareClaudeProfileHistory(args)
  expect(readFileSync(joined, 'utf8')).toBe('second')
  expect(await readClaudeHistorySharingStatus(profileHome, shared)).toBe('shared')
})

it('reports a partial share when a kept conversation sits beside an unreadable folder', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-sharing-unreadable-'))
  const profileHome = join(root, 'claude-profiles', 'a1', 'home')
  mkdirSync(profileHome, { recursive: true })
  await shareClaudeProfileHistory({ profileHome, userHome: root })
  const kept = join(profileHome, 'projects.1.orca-profile-merge')
  mkdirSync(join(kept, 'locked'), { recursive: true })
  writeFileSync(join(kept, 'zz-chat.jsonl'), 'own')
  expect(await readClaudeHistorySharingStatus(profileHome, join(root, '.claude'))).toBe(
    'partly-shared'
  )
})
