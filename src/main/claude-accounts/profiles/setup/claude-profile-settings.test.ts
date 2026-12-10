import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

it('keeps keys and gateways out of an account’s settings so its own login is used', () => {
  const source = join(dir, 'default-settings.json')
  const target = join(dir, 'account-settings.json')
  const record = join(dir, 'settings-sync.json')
  const write = (file: string, value: unknown): void => writeFileSync(file, JSON.stringify(value))
  const kept = { MAX_THINKING_TOKENS: '8000' }
  write(source, {
    model: 'opus',
    apiKeyHelper: 'print-key',
    env: { ...kept, ANTHROPIC_API_KEY: 'sk', ANTHROPIC_BASE_URL: 'https://gateway.example' }
  })
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ model: 'opus', env: kept })

  // A record written before keys were dropped still marks the default env unchanged.
  const digest = (value: unknown): string =>
    createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const defaults = JSON.parse(readFileSync(source, 'utf8')) as Record<string, unknown>
  write(
    record,
    Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, digest(value)]))
  )
  const edited = { MAX_THINKING_TOKENS: '16000' }
  write(target, { model: 'opus', env: { ...edited, anthropic_auth_token: 'sk' } })
  expect(syncClaudeProfileSettings(source, target, record)).toBe('synced')
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ model: 'opus', env: edited })
})
