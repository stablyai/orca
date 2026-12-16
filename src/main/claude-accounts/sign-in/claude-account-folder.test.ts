import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

import {
  claudeStateFile,
  claudeStateFileAsync,
  readClaudeFolderLogin,
  readClaudeFolderLoginAsync
} from './claude-account-folder'
import { readClaudeStateObjectAsync } from './claude-state-login'

const roots: string[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.mocked(readFile).mockClear()
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'claude-account-folder-'))
  roots.push(root)
  return { root }
}

it.each(['sync', 'async'] as const)(
  'refreshes shared login identity after an equal-metadata local replacement primed by %s',
  async (mode) => {
    const { root } = fixture()
    const state = join(root, '.claude.json')
    const staged = join(root, '.claude.next.json')
    const stamp = new Date('2025-01-01T00:00:00Z')
    writeFileSync(state, JSON.stringify({ oauthAccount: { emailAddress: 'a@example.test' } }))
    utimesSync(state, stamp, stamp)
    const first =
      mode === 'sync' ? readClaudeFolderLogin(state) : await readClaudeFolderLoginAsync(state)
    expect(first?.email).toBe('a@example.test')
    writeFileSync(staged, JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } }))
    utimesSync(staged, stamp, stamp)
    renameSync(staged, state)
    expect(readClaudeFolderLogin(state)?.email).toBe('b@example.test')
    expect((await readClaudeFolderLoginAsync(state))?.email).toBe('b@example.test')
  }
)

it.each(['sync', 'async', 'removed'] as const)(
  'keeps a newer %s observation after an older async read finishes',
  async (mode) => {
    const { root } = fixture()
    const state = join(root, '.claude.json')
    const staged = join(root, '.claude.next.json')
    const oldState = JSON.stringify({ oauthAccount: { emailAddress: 'a@example.test' } })
    writeFileSync(state, oldState)
    const delivery = Promise.withResolvers<string>()
    const started = Promise.withResolvers<void>()
    vi.mocked(readFile).mockImplementationOnce(() => {
      started.resolve()
      return delivery.promise
    })
    const older = readClaudeFolderLoginAsync(state)
    await started.promise
    if (mode === 'removed') {
      unlinkSync(state)
      expect(readClaudeFolderLogin(state)).toBeNull()
    } else {
      writeFileSync(staged, JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } }))
      renameSync(staged, state)
      const newer =
        mode === 'sync' ? readClaudeFolderLogin(state) : await readClaudeFolderLoginAsync(state)
      expect(newer?.email).toBe('b@example.test')
    }
    delivery.resolve(oldState)
    expect((await older)?.email).toBe('a@example.test')
    if (mode === 'removed') {
      writeFileSync(state, JSON.stringify({ oauthAccount: { emailAddress: 'c@example.test' } }))
      expect(readClaudeFolderLogin(state, 5_000)?.email).toBe('c@example.test')
    } else {
      expect(readClaudeFolderLogin(state, 5_000)?.email).toBe('b@example.test')
    }
  }
)

it('replaces an older synchronous observation with a newer async login', async () => {
  const { root } = fixture()
  const state = join(root, '.claude.json')
  writeFileSync(state, JSON.stringify({ oauthAccount: { emailAddress: 'a@example.test' } }))
  expect(readClaudeFolderLogin(state)?.email).toBe('a@example.test')
  writeFileSync(state, JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } }))
  // Why: same-size writes in one timestamp tick share a signature on coarse filesystem clocks.
  utimesSync(state, new Date(2), new Date(2))
  expect((await readClaudeFolderLoginAsync(state))?.email).toBe('b@example.test')
  expect(readClaudeFolderLogin(state, 5_000)?.email).toBe('b@example.test')
})

const stateJson = (emailAddress: string) => JSON.stringify({ oauthAccount: { emailAddress } })

it('ignores empty or directory .config.json beside .claude.json and preserves non-empty .config.json', async () => {
  for (const setup of [
    (dir: string) => writeFileSync(join(dir, '.config.json'), ''),
    (dir: string) => mkdirSync(join(dir, '.config.json'))
  ]) {
    const { root } = fixture()
    setup(root)
    const primary = join(root, '.claude.json')
    writeFileSync(primary, stateJson('user@example.test'))
    expect(claudeStateFile(root, root)).toBe(primary)
    expect(await claudeStateFileAsync(root, root)).toBe(primary)
  }

  const { root } = fixture()
  const legacy = join(root, '.config.json')
  writeFileSync(legacy, stateJson('legacy@example.test'))
  writeFileSync(join(root, '.claude.json'), stateJson('primary@example.test'))
  expect(claudeStateFile(root, root)).toBe(legacy)
  expect(await claudeStateFileAsync(root, root)).toBe(legacy)
})

it('recovers immediately on rewrite during I/O cooldown, after cooldown elapses, and on Windows EBUSY', async () => {
  const { root } = fixture()
  const winState = join(root, '.claude-win.json')
  writeFileSync(winState, stateJson('retry@example.test'))
  vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
  expect(await readClaudeStateObjectAsync(winState, 'win32')).toEqual({
    kind: 'parsed',
    value: { oauthAccount: { emailAddress: 'retry@example.test' } }
  })

  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  const rewritten = join(root, '.claude-rewritten.json')
  writeFileSync(rewritten, stateJson('before@example.test'))
  vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('io error'), { code: 'EIO' }))
  expect(await readClaudeFolderLoginAsync(rewritten)).toBeNull()
  const staged = join(root, '.claude-rewritten.next.json')
  writeFileSync(staged, stateJson('after@example.test'))
  renameSync(staged, rewritten)
  expect(readClaudeFolderLogin(rewritten)?.email).toBe('after@example.test')

  const state = join(root, '.claude.json')
  writeFileSync(state, stateJson('win@example.test'))
  vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('io error'), { code: 'EIO' }))
  expect(await readClaudeFolderLoginAsync(state)).toBeNull()
  expect(await readClaudeFolderLoginAsync(state)).toBeNull()
  vi.advanceTimersByTime(2_000)
  expect((await readClaudeFolderLoginAsync(state))?.email).toBe('win@example.test')
})
