import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProfilePaths from '../claude-profile-paths'

const onRead = vi.hoisted(() => ({ current: (_file: string) => {} }))
vi.mock('../claude-profile-paths', async (original) => {
  const paths = await original<typeof ProfilePaths>()
  return {
    ...paths,
    readClaudeProfileObject: (file: string) => {
      const result = paths.readClaudeProfileObject(file)
      onRead.current(file)
      return result
    }
  }
})
import { linkClaudeProfileSettings } from './claude-profile-settings-link'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import { provisionClaudeAccountProfile } from './claude-profile-setup'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-'))
  onRead.current = () => {}
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps an account edit saved between the sync’s read and its write', () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  write(source, { model: 'opus', effort: 'low', theme: 'light' })
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')

  write(target, { model: 'sonnet', effort: 'low', theme: 'custom:orca' })
  write(source, { model: 'opus', effort: 'high', theme: 'dark' })
  let edited = false
  onRead.current = (file) => {
    if (file === target && !edited) {
      edited = true
      write(target, { model: 'haiku', effort: 'low', theme: 'custom:orca' })
    }
  }
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')

  // A changed default theme still replaces the account's, as on main.
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
    model: 'haiku',
    effort: 'high',
    theme: 'dark'
  })
})

describe.skipIf(process.platform === 'win32')('linkClaudeProfileSettings', () => {
  it('migrates an existing copy with account-only edits to a symlink and keeps a one-time backup', async () => {
    const source = join(dir, 'default', 'settings.json')
    const profileRoot = join(dir, 'profile')
    const target = join(profileRoot, 'home', 'settings.json')
    const record = join(profileRoot, 'settings-sync.json')
    const backup = join(profileRoot, 'settings-before-link.json')
    mkdirSync(join(dir, 'default'), { recursive: true })
    mkdirSync(join(profileRoot, 'home'), { recursive: true })

    writeFileSync(source, JSON.stringify({ model: 'opus', effortLevel: 'low' }))
    expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')
    expect(existsSync(record)).toBe(true)

    // User picks a different model inside the account and updates ~/.claude/settings.json.
    const accountCopy = JSON.stringify({ model: 'haiku', effortLevel: 'low', customOnly: true })
    writeFileSync(target, accountCopy)
    writeFileSync(source, JSON.stringify({ model: 'opus', effortLevel: 'high' }))

    expect(await linkClaudeProfileSettings(source, target, record)).toBe('linked')
    expect(lstatSync(target).isSymbolicLink()).toBe(true)
    expect(realpathSync(target)).toBe(realpathSync(source))
    expect(existsSync(record)).toBe(false)
    expect(readFileSync(backup, 'utf8')).toBe(accountCopy)
    expect(statSync(backup).mode & 0o777).toBe(0o600)
    // Personal ~/.claude/settings.json must never be mutated by migration.
    expect(JSON.parse(readFileSync(source, 'utf8'))).toEqual({ model: 'opus', effortLevel: 'high' })

    // Idempotent on subsequent launches.
    expect(await linkClaudeProfileSettings(source, target, record)).toBe('unchanged')
  })

  it('backs up account-only key deletions before linking', async () => {
    const source = join(dir, 'default', 'settings.json')
    const profileRoot = join(dir, 'profile')
    const target = join(profileRoot, 'home', 'settings.json')
    const record = join(profileRoot, 'settings-sync.json')
    const backup = join(profileRoot, 'settings-before-link.json')
    mkdirSync(join(dir, 'default'), { recursive: true })
    mkdirSync(join(profileRoot, 'home'), { recursive: true })

    writeFileSync(source, JSON.stringify({ model: 'opus' }))
    expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')
    // User deleted `model` only inside this account.
    writeFileSync(target, '{}')

    expect(await linkClaudeProfileSettings(source, target, record)).toBe('linked')
    expect(lstatSync(target).isSymbolicLink()).toBe(true)
    expect(readFileSync(backup, 'utf8')).toBe('{}')
  })

  it('preserves the pre-link copy in a 0600 backup when migrating any regular file', async () => {
    const source = join(dir, 'default', 'settings.json')
    const profileRoot = join(dir, 'profile')
    const target = join(profileRoot, 'home', 'settings.json')
    const record = join(profileRoot, 'settings-sync.json')
    const backup = join(profileRoot, 'settings-before-link.json')
    mkdirSync(join(dir, 'default'), { recursive: true })
    mkdirSync(join(profileRoot, 'home'), { recursive: true })

    writeFileSync(source, JSON.stringify({ model: 'opus', effortLevel: 'low' }))
    expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')
    const preLink = readFileSync(target, 'utf8')
    writeFileSync(source, JSON.stringify({ model: 'opus', effortLevel: 'high', addedKey: true }))

    expect(await linkClaudeProfileSettings(source, target, record)).toBe('linked')
    expect(lstatSync(target).isSymbolicLink()).toBe(true)
    expect(readFileSync(backup, 'utf8')).toBe(preLink)
    expect(statSync(backup).mode & 0o777).toBe(0o600)
  })

  it('preserves an existing backup alongside a recreated copy on retry', async () => {
    const source = join(dir, 'default', 'settings.json')
    const profileRoot = join(dir, 'profile')
    const target = join(profileRoot, 'home', 'settings.json')
    const record = join(profileRoot, 'settings-sync.json')
    const backup = join(profileRoot, 'settings-before-link.json')
    mkdirSync(join(dir, 'default'), { recursive: true })
    mkdirSync(join(profileRoot, 'home'), { recursive: true })

    writeFileSync(source, JSON.stringify({ model: 'opus' }))
    const originalBackup = JSON.stringify({ model: 'first-account-edit' })
    writeFileSync(backup, originalBackup)
    const newerAccountEdit = JSON.stringify({ model: 'haiku', newEdit: true })
    writeFileSync(target, newerAccountEdit)

    expect(await linkClaudeProfileSettings(source, target, record)).toBe('linked')
    expect(lstatSync(target).isSymbolicLink()).toBe(true)
    expect(readFileSync(backup, 'utf8')).toBe(originalBackup)
    const secondary = readdirSync(profileRoot).find(
      (name) => name.startsWith('settings-before-link-') && name.endsWith('.json')
    )
    expect(secondary).toBeDefined()
    expect(readFileSync(join(profileRoot, secondary!), 'utf8')).toBe(newerAccountEdit)
  })

  it('returns absent without creating a dangling link when personal settings are missing, and preserves user-owned symlinks', async () => {
    const source = join(dir, 'default', 'settings.json')
    const target = join(dir, 'profile', 'home', 'settings.json')
    const record = join(dir, 'profile', 'settings-sync.json')
    mkdirSync(join(dir, 'default'), { recursive: true })
    mkdirSync(join(dir, 'profile', 'home'), { recursive: true })

    expect(await linkClaudeProfileSettings(source, target, record)).toBe('absent')
    expect(existsSync(target)).toBe(false)

    const other = join(dir, 'other.json')
    writeFileSync(source, '{}')
    writeFileSync(other, '{}')
    symlinkSync(other, target, 'file')
    expect(await linkClaudeProfileSettings(source, target, record)).toBe('user-owned')
    expect(realpathSync(target)).toBe(realpathSync(other))
  })

  it('skips per-profile hook installation on POSIX when settings.json links to the default home', async () => {
    const userHome = join(dir, 'user')
    const dataRoot = join(dir, 'data')
    mkdirSync(join(userHome, '.claude'), { recursive: true })
    writeFileSync(join(userHome, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }))
    const installHooks = vi.fn(() => ({
      agent: 'claude' as const,
      state: 'installed' as const,
      configPath: '',
      managedHooksPresent: true,
      detail: null
    }))
    const profile = {
      version: 1 as const,
      accountId: 'acct-1',
      target: { executionHostId: 'local' as const, runtime: 'host' as const },
      home: join(dataRoot, 'claude-profiles', 'acct-1', 'home')
    }

    const report = await provisionClaudeAccountProfile({
      dataRoot,
      profile,
      userHome,
      installHooks,
      platform: 'linux'
    })

    expect(report.outcome).toBe('prepared')
    expect(report.surfaces['settings.json']).toBe('linked')
    expect(report.surfaces.hooks).toBe('absent')
    expect(installHooks).not.toHaveBeenCalled()
    expect(lstatSync(join(profile.home, 'settings.json')).isSymbolicLink()).toBe(true)
  })
})
