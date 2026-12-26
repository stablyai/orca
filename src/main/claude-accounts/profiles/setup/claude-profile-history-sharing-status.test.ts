import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { shareClaudeProfileHistory } from './claude-profile-history'
import { readClaudeHistorySharingStatus } from './claude-profile-history-sharing-status'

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
