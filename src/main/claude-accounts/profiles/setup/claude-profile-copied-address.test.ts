import {
  installClaudeProfileRouter,
  prepareClaudeTerminalEnv
} from '../routing/claude-profile-installed-router'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { describeClaudeProfile, prepareClaudeProfileDirectory } from '../claude-profile-paths'
import { ClaudeProfileRouter } from '../routing/claude-profile-router'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import { syncClaudeProfileSettings } from './claude-profile-settings'

const address = 'http://127.0.0.1:8099'
function fixture() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'address-'))
  const userHome = join(dataRoot, 'user')
  const profile = describeClaudeProfile(dataRoot, 'saved', {
    runtime: 'host',
    executionHostId: 'local'
  })
  const file = join(profile.home, 'settings.json')
  const marker = join(dirname(profile.home), 'address-checked.json')
  const source = join(userHome, '.claude', 'settings.json')
  mkdirSync(dirname(source), { recursive: true })
  prepareClaudeProfileDirectory(dataRoot, profile, userHome)()
  const write = (env = {}) =>
    writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: address, ...env } }))
  write()
  const read = () => JSON.parse(readFileSync(file, 'utf8')).env.ANTHROPIC_BASE_URL
  const setup = (resumeHooksOnly = false) =>
    provisionClaudeAccountProfile({
      dataRoot,
      userHome,
      profile,
      installHooks: null,
      skipManagedHooks: true,
      resumeHooksOnly
    })
  return { dataRoot, userHome, profile, file, source, marker, write, read, setup }
}

let f: ReturnType<typeof fixture>
beforeEach(() => {
  f = fixture()
})
afterEach(() => {
  installClaudeProfileRouter(undefined)
  vi.restoreAllMocks()
  rmSync(f.dataRoot, { recursive: true, force: true })
})

it.each([false, true])(
  'keeps the empty override through deferred and resumed setup (resume %s)',
  async (resume) => {
    f.write({ ANTHROPIC_API_KEY: '' })
    await f.setup(resume)
    expect(f.read()).toBe('')
    expect(JSON.parse(readFileSync(f.marker, 'utf8'))).toEqual({ address, source: 'settings.json' })
    if (process.platform !== 'win32') {
      expect(statSync(f.marker).mode & 0o777).toBe(0o600)
    }
    writeFileSync(f.source, JSON.stringify({ env: { SHARED: 'updated' } }))
    await f.setup()
    expect(f.read()).toBe('')
    f.write()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await f.setup()
    expect(f.read()).toBe(address)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls.flat().join(' ')).not.toContain(address)
  }
)

it('keeps paired settings and never edits a symlink target', async () => {
  f.write({ ANTHROPIC_AUTH_TOKEN: 'present' })
  await f.setup()
  expect(f.read()).toBe(address)
  expect(existsSync(f.marker)).toBe(true)
  rmSync(f.marker)
  rmSync(f.file)
  writeFileSync(f.source, JSON.stringify({ env: { ANTHROPIC_BASE_URL: address } }))
  symlinkSync(f.source, f.file)
  await f.setup()
  expect(existsSync(f.marker)).toBe(false)
  expect(f.read()).toBe(address)
})

it.each([false, true])(
  'finishes after interruption before or after the settings write (%s)',
  async (emptied) => {
    writeFileSync(
      join(dirname(f.marker), 'address-pending.json'),
      JSON.stringify({ address, source: 'settings.json' })
    )
    if (emptied) {
      f.write({ ANTHROPIC_BASE_URL: '' })
    }
    await f.setup()
    expect(f.read()).toBe('')
    expect(JSON.parse(readFileSync(f.marker, 'utf8'))).toEqual({ address, source: 'settings.json' })
  }
)

it.each([false, true])('serializes sync and repair in either order (%s)', async (syncFirst) => {
  writeFileSync(f.source, JSON.stringify({ env: { SHARED: 'changed' } }))
  const sync = () =>
    syncClaudeProfileSettings(f.source, f.file, join(dirname(f.marker), 'settings-sync.json'))
  await Promise.all(syncFirst ? [sync(), f.setup(true)] : [f.setup(true), sync()])
  expect(JSON.parse(readFileSync(f.file, 'utf8')).env).toEqual({
    ANTHROPIC_BASE_URL: '',
    SHARED: 'changed'
  })
})

function launchRouter(
  env: NodeJS.ProcessEnv,
  runSetup: NonNullable<ConstructorParameters<typeof ClaudeProfileRouter>[0]['runSetup']>
) {
  return new ClaudeProfileRouter({
    dataRoot: f.dataRoot,
    userHome: f.userHome,
    env,
    getSettings: () => ({
      claudeManagedAccounts: [
        {
          id: 'saved',
          email: 'saved@example.invalid',
          managedAuthPath: f.profile.home,
          managedAuthRuntime: 'host',
          authMethod: 'subscription-oauth',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeClaudeManagedAccountId: 'saved',
      disabledTuiAgents: [],
      agentStatusHooksEnabled: false
    }),
    runSetup
  })
}

it('opens a plain terminal on a failed repair but refuses a managed Claude launch and retries', async () => {
  let fail = true
  const router = launchRouter({}, async (job) => {
    if (fail && job.addressOnly) {
      return { outcome: 'refused', warnings: [], surfaces: { 'settings.json': 'failed' } }
    }
    return provisionClaudeAccountProfile({ ...job, installHooks: null })
  })
  installClaudeProfileRouter(router)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(
    prepareClaudeTerminalEnv({ TERM: 'xterm' }, { runtime: 'host' }, false)
  ).resolves.toMatchObject({ TERM: 'xterm' })
  expect(warn.mock.calls.flat().join(' ')).not.toContain(address)
  await expect(router.prepareLaunch()).rejects.toMatchObject({ reason: 'claudeAccountSetupFailed' })
  fail = false
  await router.prepareLaunch()
  expect(f.read()).toBe('')
})

it('never dispatches address work for a shell key, invalid input or a different pending value', async () => {
  const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: 'present' }
  const attempts: string[] = []
  const router = launchRouter(env, async (job) => {
    if (job.addressOnly) {
      attempts.push(job.profile.accountId)
    }
    return { outcome: 'prepared', warnings: [], surfaces: {} }
  })
  await router.prepareLaunch()
  delete env.ANTHROPIC_API_KEY
  writeFileSync(f.file, '{')
  await router.prepareLaunch()
  f.write()
  writeFileSync(
    join(dirname(f.marker), 'address-pending.json'),
    JSON.stringify({ address: 'https://other.invalid' })
  )
  await router.prepareLaunch()
  expect(attempts).toEqual([])
})

it('rechecks on the first launch without a shell credential before the refresh starts', async () => {
  const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: 'present' }
  const observed: string[] = []
  const router = launchRouter(env, async (job) => {
    if (!job.addressOnly) {
      observed.push(f.read())
    }
    return provisionClaudeAccountProfile({ ...job, installHooks: null })
  })
  await router.prepareLaunch()
  expect(f.read()).toBe(address)
  expect(existsSync(f.marker)).toBe(false)
  delete env.ANTHROPIC_API_KEY
  await router.prepareLaunch()
  expect(observed).toEqual([address, ''])
})

it('overrides a state-only address without changing the state file', async () => {
  const state = join(f.profile.home, '.claude.json')
  const raw = JSON.stringify({ env: { ANTHROPIC_BASE_URL: address } })
  writeFileSync(state, raw)
  rmSync(f.file)
  await f.setup()
  expect(f.read()).toBe('')
  expect(readFileSync(state, 'utf8')).toBe(raw)
  expect(JSON.parse(readFileSync(f.marker, 'utf8'))).toEqual({ address, source: '.claude.json' })
})

it('respects a credential in the other file', async () => {
  writeFileSync(
    join(f.profile.home, '.claude.json'),
    JSON.stringify({ env: { ANTHROPIC_API_KEY: 'present' } })
  )
  await f.setup()
  expect(f.read()).toBe(address)
  expect(existsSync(f.marker)).toBe(true)
})
