import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { writeHooksJson } from '../../../agent-hooks/installation/configuration/hooks-json-write'
import {
  claudeProfileMarkerPath,
  describeClaudeProfile,
  readClaudeProfileObject
} from '../claude-profile-paths'
import { provisionClaudeProfile } from './claude-profile-provisioning'
import { claudeProfileSettingsPaths, syncClaudeProfileSettings } from './claude-profile-settings'
import { syncClaudeProfileAccountSettings } from './claude-profile-settings-session'

let root: string
let userHome: string
let base: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-profile-settings-'))
  userHome = join(root, 'personal')
  base = join(userHome, '.claude')
  mkdirSync(base, { recursive: true })
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

function preparedProfile(id = 'a') {
  const profile = describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
  mkdirSync(profile.home, { recursive: true })
  writeFileSync(
    claudeProfileMarkerPath(profile),
    JSON.stringify({ version: 1, accountId: id, runtime: 'host' })
  )
  return profile
}

const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))

function sync(home: string, themeBeforeOrca?: string | null) {
  const [source, target, record] = claudeProfileSettingsPaths(home, base)
  return syncClaudeProfileSettings(
    { input: readClaudeProfileObject(source), themeBeforeOrca },
    target,
    record
  )
}

it('never writes settings or hooks through a linked account settings.json', async () => {
  const profile = preparedProfile()
  const outside = join(root, 'dotfiles-settings.json')
  writeFileSync(outside, '{"theme":"mine"}\n')
  symlinkSync(outside, join(profile.home, 'settings.json'))
  writeFileSync(join(base, 'settings.json'), '{"model":"base"}')
  const report = await syncClaudeProfileAccountSettings(
    { dataRoot: root, userHome, userConfigDir: undefined, hooks: true, claudeVersion: undefined },
    profile,
    { input: readClaudeProfileObject(join(base, 'settings.json')) },
    // The hook writer resolves links before writing, as the real installer does.
    (configDir) => writeHooksJson(join(configDir, 'settings.json'), { hooks: { Stop: [] } })
  )
  expect(report.surfaces['settings.json']).toBe('user-owned')
  expect(readFileSync(outside, 'utf8')).toBe('{"theme":"mine"}\n')
})

it.skipIf(process.platform === 'win32')('keeps an owner-only account copy owner-only', () => {
  const profile = preparedProfile()
  writeFileSync(join(base, 'settings.json'), '{"model":"one"}', { mode: 0o644 })
  sync(profile.home)
  const target = join(profile.home, 'settings.json')
  expect(statSync(target).mode & 0o777).toBe(0o600)
  writeFileSync(join(base, 'settings.json'), '{"model":"two"}', { mode: 0o644 })
  sync(profile.home)
  expect(read(target)).toEqual({ model: 'two' })
  expect(statSync(target).mode & 0o777).toBe(0o600)
})

it("keeps an account's own theme while and after Orca's theme is in the System default", () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(join(base, 'settings.json'), '{"theme":"light"}')
  sync(profile.home)
  writeFileSync(target, '{"theme":"daltonized"}')
  writeFileSync(join(base, 'settings.json'), '{"theme":"custom:orca","model":"m"}')
  sync(profile.home, 'light')
  expect(read(target)).toEqual({ theme: 'daltonized', model: 'm' })
  // Released: the System default gets back the theme Orca replaced.
  writeFileSync(join(base, 'settings.json'), '{"theme":"light","model":"m"}')
  sync(profile.home)
  expect(read(target)).toEqual({ theme: 'daltonized', model: 'm' })
})

it("keeps an account's own theme when the replaced theme is unknown", () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(join(base, 'settings.json'), '{"theme":"light"}')
  sync(profile.home)
  writeFileSync(target, '{"theme":"daltonized"}')
  writeFileSync(join(base, 'settings.json'), '{"theme":"custom:orca"}')
  sync(profile.home, undefined)
  expect(read(target)).toEqual({ theme: 'daltonized' })
  writeFileSync(join(base, 'settings.json'), '{"theme":"light"}')
  sync(profile.home)
  expect(read(target)).toEqual({ theme: 'daltonized' })
})

it('gives a new account the System default theme, including Orca’s', () => {
  const profile = preparedProfile()
  writeFileSync(join(base, 'settings.json'), '{"theme":"custom:orca"}')
  sync(profile.home, 'light')
  expect(read(join(profile.home, 'settings.json'))).toEqual({ theme: 'custom:orca' })
})

it('does not share settings backups or a differently cased settings.json', async () => {
  const profile = preparedProfile()
  writeFileSync(join(profile.home, 'settings.json'), '{"model":"account"}')
  for (const name of [
    'settings.json.bak',
    'settings.json.bak.1',
    'settings copy.json',
    'credentials-old.json',
    'keybindings.json.orig'
  ]) {
    writeFileSync(join(base, name), '{"env":{"ANTHROPIC_API_KEY":"old"}}')
  }
  writeFileSync(join(base, 'keybindings.json'), '{}')
  // On a case-insensitive disk this is the System default's settings.json itself.
  if (!existsSync(join(base, 'Settings.JSON'))) {
    writeFileSync(join(base, 'Settings.JSON'), '{"model":"other"}')
  }
  await provisionClaudeProfile({ profileHome: profile.home, userHome, syncSettings: false })
  expect(readdirSync(profile.home).sort()).toEqual(['keybindings.json', 'settings.json'])
  expect(read(join(profile.home, 'settings.json'))).toEqual({ model: 'account' })
})
