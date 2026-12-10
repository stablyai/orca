import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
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
import { syncClaudeProfileSettings } from './claude-profile-settings'

const dir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-'))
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

it('keeps the profile settings while the default file is temporarily absent', () => {
  const caseDir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-absent-'))
  const source = join(caseDir, 'default-settings.json')
  const target = join(caseDir, 'account-settings.json')
  const record = join(caseDir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  try {
    write(source, { permissions: { deny: ['Read(.env)'] }, theme: 'dark' })
    expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')
    const synced = readFileSync(target, 'utf8')

    rmSync(source)

    expect(syncClaudeProfileSettings(source, target, record)).toBe('unchanged')
    expect(readFileSync(target, 'utf8')).toBe(synced)
  } finally {
    rmSync(caseDir, { recursive: true, force: true })
  }
})

it('keeps account-local settings when the default file first appears', () => {
  const caseDir = mkdtempSync(join(tmpdir(), 'claude-profile-settings-initial-absence-'))
  const source = join(caseDir, 'default-settings.json')
  const target = join(caseDir, 'account-settings.json')
  const record = join(caseDir, 'settings-sync.json')
  try {
    expect(syncClaudeProfileSettings(source, target, record)).toBe('unchanged')
    expect(readFileSync(record, 'utf8')).toBe('{}\n')

    writeFileSync(target, JSON.stringify({ model: 'sonnet' }))
    writeFileSync(source, JSON.stringify({ permissions: { deny: ['Read(.env)'] }, theme: 'dark' }))

    expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
      model: 'sonnet',
      permissions: { deny: ['Read(.env)'] },
      theme: 'dark'
    })
  } finally {
    rmSync(caseDir, { recursive: true, force: true })
  }
})
