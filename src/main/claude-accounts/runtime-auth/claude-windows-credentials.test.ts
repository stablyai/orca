import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '#shared/secure-storage/windows-security-addon.test-fixture'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { CredentialChangeWatcher } from '../../rate-limits/service/credential-change-fingerprint'
import { claudeKeychainService } from './keychain'
import { claudeLoginRenewalDue } from './claude-login-renewal-due'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, stat: vi.fn(fs.stat) }
})

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
let dir: string
let entry: string
let store: Map<string, string>
let reads: number
let refuse: number | undefined

const login = (token: string, expiresIn = HOUR, mcpToken = '') =>
  JSON.stringify({
    claudeAiOauth: { accessToken: token, refreshToken: 'r', expiresAt: NOW + expiresIn },
    ...(mcpToken
      ? { mcpOAuth: { s: { serverName: 's', serverUrl: 'https://s.test', accessToken: mcpToken } } }
      : {})
  })
const saveFile = (contents: string) => writeFile(path.join(dir, '.credentials.json'), contents)
const turnSwitch = (on: boolean) =>
  writeFile(
    path.join(dir, '.claude.json'),
    JSON.stringify({ cachedGrowthBookFeatures: { tengu_windows_credman: on } })
  )
const read = () =>
  readClaudeOAuthCredentials({ credentialsFileConfigDir: dir, keychainConfigDir: dir })
const helperHeldBack = () => claudeLoginRenewalDue({ CLAUDE_CONFIG_DIR: dir })

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  dir = await mkdtemp(path.join(tmpdir(), 'orca-claude-entry-'))
  entry = `${claudeKeychainService(dir)}/claude-code-user`
  store = new Map()
  reads = 0
  refuse = undefined
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  setWindowsSecurityForTests({
    ...createFakeWindowsSecurity(),
    readGenericCredentialAsync: async (target) => {
      reads += 1
      if (refuse) {
        throw Object.assign(new Error('CredReadW failed'), { win32Code: refuse })
      }
      const text = store.get(target)
      return text === undefined ? null : Buffer.from(text)
    }
  })
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetWindowsSecurityLoadForTests()
  await rm(dir, { recursive: true, force: true })
})

it('reads only the file, without a native call, while the switch is off', async () => {
  await turnSwitch(false)
  store.set(entry, login('left-behind'))
  expect(await read()).toEqual({ token: null, hasRefreshableCredentials: false, source: 'none' })
  await saveFile(login('file'))
  expect(await read()).toMatchObject({ token: 'file', source: 'credentials-file' })
  expect(reads).toBe(0)
})

it('prefers an expired entry to a newer file, holds helpers for it, and uses the file without one', async () => {
  await turnSwitch(true)
  await saveFile(login('file', 5 * HOUR))
  expect(await read()).toMatchObject({ token: 'file' })
  store.set(entry, login('entry', -HOUR))
  expect(await read()).toMatchObject({ token: 'entry' })
  expect(await helperHeldBack()).toBe(true)
})

it('joins the base64 pieces of a large login and treats one with a missing piece as unknown', async () => {
  await turnSwitch(true)
  const large = (mcpToken: string) => login('entry', HOUR, mcpToken)
  const text = Buffer.from(large('é'.repeat((3426 - large('x').length + 1) >> 1))).toString(
    'base64'
  )
  const list = `{"n":2,"l":${text.length}}`
  expect(list).toBe('{"n":2,"l":4568}')
  store.set(`${entry}#m`, list)
  store.set(`${entry}#0`, text.slice(0, 2400))
  store.set(`${entry}#1`, text.slice(2400))
  expect(await read()).toMatchObject({ token: 'entry', mcpOAuthServers: [{ name: 's' }] })
  expect(await helperHeldBack()).toBe(false)

  await saveFile(login('old', -HOUR))
  store.delete(`${entry}#1`)
  expect(await read()).toMatchObject({ token: null, unavailable: true })
})

it('uses only the file, as with the switch off, when Windows refuses the store', async () => {
  await turnSwitch(true)
  refuse = 5
  expect(await read()).toEqual({ token: null, hasRefreshableCredentials: false, source: 'none' })
  expect(await helperHeldBack()).toBe(false)
  await saveFile(login('file'))
  const fromFile = await read()
  expect(fromFile).toMatchObject({ token: 'file', source: 'credentials-file' })
  expect(fromFile.unavailable).toBeUndefined()
})

it('never calls a login it could not read this time signed out, and holds helpers for it', async () => {
  await turnSwitch(true)
  refuse = 1450
  expect(await read()).toMatchObject({ token: null, unavailable: true })
  expect(await helperHeldBack()).toBe(true)
  setWindowsSecurityForTests(null)
  expect(await read()).toMatchObject({ token: null, unavailable: true })
  expect(await helperHeldBack()).toBe(true)
})

it('keeps to the entry while Claude replaces its state file', async () => {
  await turnSwitch(true)
  store.set(entry, login('entry'))
  expect(await read()).toMatchObject({ token: 'entry' })
  const real = vi.mocked(stat).getMockImplementation()!
  let missed = false
  vi.mocked(stat).mockImplementation(async (file, options) => {
    if (!missed && file === path.join(dir, '.claude.json')) {
      missed = true
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    }
    return real(file, options)
  })
  expect(await read()).toMatchObject({ token: 'entry' })
  expect(missed).toBe(true)
  vi.mocked(stat).mockImplementation(real)
})

it('stops watching for a changed login when the usage read is stopped and the folder hangs', async () => {
  const real = vi.mocked(stat).getMockImplementation()!
  vi.mocked(stat).mockImplementation(() => new Promise(() => {}))
  const stop = new AbortController()
  const watched = new CredentialChangeWatcher().watchHost('claude', 'host', dir, stop.signal, {
    credentialsFileConfigDir: dir,
    keychainConfigDir: dir
  })
  stop.abort()
  await watched
  vi.mocked(stat).mockImplementation(real)
})

it('names the entry after the folder as the person’s shell profile spells it', async () => {
  await turnSwitch(true)
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  onTestFinished(() => void vi.unstubAllEnvs())
  store.set(`${claudeKeychainService(`${dir}/`)}/claude-code-user`, login('entry'))
  const location = { credentialsFileConfigDir: dir, keychainConfigDir: dir }
  const launchEnv = async () => ({ CLAUDE_CONFIG_DIR: `${dir}/` })
  expect(await readClaudeOAuthCredentials({ ...location, launchEnv })).toMatchObject({
    token: 'entry'
  })
})
