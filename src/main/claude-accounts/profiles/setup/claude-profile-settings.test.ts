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
import { Worker } from 'node:worker_threads'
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

function sync(home: string, themeBeforeOrca?: string | null, background = false) {
  const [source, target, record] = claudeProfileSettingsPaths(home, base)
  return syncClaudeProfileSettings(
    {
      input: readClaudeProfileObject(source),
      mode: existsSync(source) ? statSync(source).mode : undefined,
      themeBeforeOrca
    },
    target,
    record,
    { background }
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

it('keeps the theme Orca restored in an account after its theme sync turns off', () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(join(base, 'settings.json'), '{"theme":"light"}')
  sync(profile.home)
  writeFileSync(target, '{"theme":"auto"}')
  // Theme sync selects its theme in both folders, then restores both.
  writeFileSync(join(base, 'settings.json'), '{"theme":"custom:orca"}')
  writeFileSync(target, '{"theme":"custom:orca"}')
  sync(profile.home, 'light')
  writeFileSync(join(base, 'settings.json'), '{"theme":"light"}')
  writeFileSync(target, '{"theme":"auto"}')
  sync(profile.home)
  expect(read(target)).toEqual({ theme: 'auto' })
})

it('keeps a theme picked in an account created while Orca’s theme was selected', () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(join(base, 'settings.json'), '{"theme":"custom:orca"}')
  sync(profile.home, 'light')
  writeFileSync(target, '{"theme":"daltonized"}')
  writeFileSync(join(base, 'settings.json'), '{"theme":"custom:orca","model":"m"}')
  sync(profile.home, 'light')
  expect(read(target)).toEqual({ theme: 'daltonized', model: 'm' })
  writeFileSync(join(base, 'settings.json'), '{"theme":"light","model":"m"}')
  sync(profile.home)
  expect(read(target)).toEqual({ theme: 'daltonized', model: 'm' })
})

it('never wipes an idle account from a missing System file or a folder without a record', () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(join(base, 'settings.json'), '{"model":"base"}')
  sync(profile.home)
  writeFileSync(target, '{"model":"account-only"}')
  rmSync(join(base, 'settings.json'))
  sync(profile.home, undefined, true)
  writeFileSync(join(base, 'settings.json'), '{"model":"base"}')
  sync(profile.home, undefined, true)
  expect(read(target)).toEqual({ model: 'account-only' })
  rmSync(join(profile.home, '..', 'settings-sync.json'))
  writeFileSync(target, '{"own":true}')
  sync(profile.home, undefined, true)
  expect(read(target)).toEqual({ own: true })
})

it('leaves an account copy untouched when the System defaults are missing', () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(target, '{"account-only":true}')
  sync(profile.home)
  expect(read(target)).toEqual({ 'account-only': true })
  expect(existsSync(join(profile.home, '..', 'settings-sync.json'))).toBe(false)
})

it('never replaces an unparsable account copy in the background', () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(join(base, 'settings.json'), '{"model":"one"}')
  sync(profile.home)
  // Claude is still writing its save.
  writeFileSync(target, '{"model":')
  writeFileSync(join(base, 'settings.json'), '{"model":"two"}')
  sync(profile.home, undefined, true)
  expect(readFileSync(target, 'utf8')).toBe('{"model":')
})

it.skipIf(process.platform === 'win32')('never widens an account copy past the System file', () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(join(base, 'settings.json'), '{"model":"one"}', { mode: 0o600 })
  writeFileSync(target, '{}', { mode: 0o644 })
  sync(profile.home)
  expect(statSync(target).mode & 0o777).toBe(0o600)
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
    'credentials.bak',
    'settings.bak',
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

it('keeps an account edit saved while a pass merges, and still applies the System change', async () => {
  const profile = preparedProfile()
  const target = join(profile.home, 'settings.json')
  writeFileSync(join(base, 'settings.json'), '{"model":"one"}')
  sync(profile.home)
  writeFileSync(join(base, 'settings.json'), '{"model":"two","effort":"high"}')
  let digests: Record<string, string> | undefined
  let edited = false
  const source = {
    input: readClaudeProfileObject(join(base, 'settings.json')),
    // Read after the account copy: Claude saves an account-only key mid-merge.
    get digests() {
      if (!edited) {
        edited = true
        writeFileSync(target, '{"model":"one","verbose":true}')
      }
      return digests
    },
    set digests(value) {
      digests = value
    }
  }
  const report = await syncClaudeProfileAccountSettings(
    { dataRoot: root, userHome, userConfigDir: undefined, hooks: false, claudeVersion: undefined },
    profile,
    source,
    null,
    { background: true }
  )
  expect(report.warnings).toEqual([])
  expect(read(target)).toEqual({ model: 'two', effort: 'high', verbose: true })
})

// Claude's own save: read (missing reads as empty), add its key, write a temp file and rename it over.
const CLAUDE_STYLE_SAVER = `
const { workerData, parentPort } = require('node:worker_threads')
const fs = require('node:fs')
const flag = new Int32Array(workerData.flag)
let missing = 0
parentPort.postMessage('started')
for (let n = 1; Atomics.load(flag, 0) === 0; n++) {
  let value = {}
  try {
    value = JSON.parse(fs.readFileSync(workerData.target, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') continue
    missing++
  }
  try {
    fs.writeFileSync(workerData.target + '.claude.tmp', JSON.stringify({ ...value, saved: n }))
    fs.renameSync(workerData.target + '.claude.tmp', workerData.target)
  } catch {}
}
parentPort.postMessage(missing)
`

// Windows renames retry with waits under contention; the move-aside window is the same on every OS.
it.skipIf(process.platform === 'win32')(
  'never lets a running Claude read the account copy as missing while passes write it',
  async () => {
    const profile = preparedProfile()
    const target = join(profile.home, 'settings.json')
    const own = { model: 'm', permissions: { deny: ['X'] } }
    writeFileSync(join(base, 'settings.json'), JSON.stringify({ ...own, v: 0 }))
    sync(profile.home)
    const flag = new Int32Array(new SharedArrayBuffer(4))
    const saver = new Worker(CLAUDE_STYLE_SAVER, {
      eval: true,
      workerData: { target, flag: flag.buffer }
    })
    const next = (): Promise<unknown> => new Promise((resolve) => saver.once('message', resolve))
    try {
      // Passes start only once the saver is saving, so the two always overlap.
      expect(await next()).toBe('started')
      const missing = next()
      for (let v = 1; v <= 2_000; v++) {
        writeFileSync(join(base, 'settings.json'), JSON.stringify({ ...own, v }))
        try {
          sync(profile.home, undefined, true)
        } catch {
          // A save landed after the read; the next pass merges it.
        }
      }
      Atomics.store(flag, 0, 1)
      expect(await missing).toBe(0)
    } finally {
      Atomics.store(flag, 0, 1)
      await saver.terminate()
    }
    expect(read(target)).toMatchObject(own)
  }
)

it.each(['malformed', 'unreadable'])(
  'repairs hooks in a valid account copy while the System file is %s',
  async (kind) => {
    const profile = preparedProfile()
    writeFileSync(join(profile.home, 'settings.json'), '{"model":"own"}')
    if (kind === 'malformed') {
      writeFileSync(join(base, 'settings.json'), '{"model":')
    } else {
      mkdirSync(join(base, 'settings.json'))
    }
    const report = await syncClaudeProfileAccountSettings(
      { dataRoot: root, userHome, userConfigDir: undefined, hooks: true, claudeVersion: undefined },
      profile,
      { input: readClaudeProfileObject(join(base, 'settings.json')) },
      (configDir) => writeHooksJson(join(configDir, 'settings.json'), { model: 'own', hooks: {} })
    )
    expect(report.surfaces).toMatchObject({ 'settings.json': 'unknown', hooks: 'merged' })
    expect(read(join(profile.home, 'settings.json'))).toEqual({ model: 'own', hooks: {} })
  }
)
