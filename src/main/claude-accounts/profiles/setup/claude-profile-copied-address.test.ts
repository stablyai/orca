import * as publication from '../../../plugins/installation/plugin-atomic-file-write'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { describeClaudeProfile, prepareClaudeProfileDirectory } from '../claude-profile-paths'
import { ClaudeProfileRouter } from '../routing/claude-profile-router'
import { provisionClaudeAccountProfile } from './claude-profile-setup'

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
  writeFileSync(join(dirname(marker), 'settings-sync.json'), '{}')
  const write = (env = {}) =>
    writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: address, ...env } }))
  write()
  const read = () => JSON.parse(readFileSync(file, 'utf8')).env.ANTHROPIC_BASE_URL
  return { dataRoot, userHome, profile, file, marker, write, read }
}

let f: ReturnType<typeof fixture>
beforeEach(() => {
  f = fixture()
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(f.dataRoot, { recursive: true, force: true })
})

function launchRouter(
  env: NodeJS.ProcessEnv = {},
  runSetup: NonNullable<ConstructorParameters<typeof ClaudeProfileRouter>[0]['runSetup']> = async (
    job
  ) => provisionClaudeAccountProfile({ ...job, installHooks: null })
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

it('keeps the empty override through sync and respects a later edit', async () => {
  f.write({ MAX_THINKING_TOKENS: 8000, DISABLE_TELEMETRY: true })
  writeFileSync(join(f.profile.home, '.claude.json'), '{')
  await launchRouter({ CLAUDE_CODE_OAUTH_TOKEN: 'inherited' }).prepareLaunch()
  expect(JSON.parse(readFileSync(f.file, 'utf8')).env).toEqual({
    ANTHROPIC_BASE_URL: '',
    MAX_THINKING_TOKENS: 8000,
    DISABLE_TELEMETRY: true
  })
  expect(JSON.parse(readFileSync(f.marker, 'utf8'))).toEqual({ address, source: 'settings.json' })
  if (process.platform !== 'win32') {
    expect(statSync(f.marker).mode & 0o777).toBe(0o600)
  }
  f.write()
  await launchRouter().prepareLaunch()
  expect(f.read()).toBe(address)
})

it.each([{ ANTHROPIC_CUSTOM_HEADERS: 'Api-Key: present' }, { ANTHROPIC_API_KEY: 123 }])(
  'retains a paired address and records the result',
  async (env) => {
    f.write(env)
    await launchRouter().prepareLaunch()
    expect(f.read()).toBe(address)
    expect(JSON.parse(readFileSync(f.marker, 'utf8'))).toEqual({})
  }
)

it('reconsiders a shell credential at the next start', async () => {
  await launchRouter({ ANTHROPIC_AUTH_TOKEN: 'present' }).prepareLaunch()
  expect(f.read()).toBe(address)
  expect(existsSync(f.marker)).toBe(false)
  await launchRouter().prepareLaunch()
  expect(f.read()).toBe('')
})

it('uses an empty override for an address from account state', async () => {
  const state = join(f.profile.home, '.claude.json')
  writeFileSync(state, readFileSync(f.file))
  rmSync(f.file)
  await launchRouter().prepareLaunch()
  expect(f.read()).toBe('')
  expect(JSON.parse(readFileSync(f.marker, 'utf8')).source).toBe('.claude.json')
})

it.each([false, true])('finishes an interrupted update after restart (%s)', async (emptied) => {
  writeFileSync(
    join(dirname(f.marker), 'address-pending.json'),
    JSON.stringify({ address, source: 'settings.json' })
  )
  if (emptied) {
    f.write({ ANTHROPIC_BASE_URL: '' })
  }
  await launchRouter().prepareLaunch()
  expect(f.read()).toBe('')
  expect(JSON.parse(readFileSync(f.marker, 'utf8')).address).toBe(address)
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'stops managed launches on a read-only home and retries after permission is restored',
  async () => {
    chmodSync(f.profile.home, 0o500)
    const router = launchRouter()
    try {
      await expect(router.prepareLaunch()).rejects.toMatchObject({
        reason: 'claudeAccountSetupFailed'
      })
      await expect(router.prepareAccount('saved', 'launch')).rejects.toMatchObject({
        reason: 'claudeAccountSetupFailed'
      })
      expect(f.read()).toBe(address)
      expect(existsSync(f.marker)).toBe(false)
    } finally {
      chmodSync(f.profile.home, 0o700)
    }
    await router.prepareLaunch()
    expect(f.read()).toBe('')
  }
)

function pauseSave() {
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let writes = 0
  const write = publication.writePluginFileAtomically
  vi.spyOn(publication, 'writePluginFileAtomically').mockImplementation(
    async (file, contents, options) => {
      if (file === f.file) {
        writes++
        entered.resolve()
        await resume.promise
      }
      await write(file, contents, options)
    }
  )
  return { entered: entered.promise, resume: resume.resolve, writes: () => writes }
}

it('keeps a credential and model saved while the update is pending', async () => {
  const pause = pauseSave()
  const launch = launchRouter().prepareLaunch()
  await pause.entered
  const edit = {
    model: 'opus',
    env: { ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: 'present' }
  }
  writeFileSync(f.file, JSON.stringify(edit))
  pause.resume()
  await launch
  expect(JSON.parse(readFileSync(f.file, 'utf8'))).toMatchObject(edit)
})

it('shares one update across startup and concurrent launches before sync', async () => {
  const pause = pauseSave()
  const observed: string[] = []
  const router = launchRouter({}, async (job) => {
    observed.push(f.read())
    return provisionClaudeAccountProfile({ ...job, installHooks: null })
  })
  router.publish()
  const launches = Array.from({ length: 100 }, () => router.prepareLaunch())
  await pause.entered
  expect(observed).toEqual([])
  expect(router.terminalEnv().CLAUDE_CONFIG_DIR).toBe(f.profile.home)
  pause.resume()
  await Promise.all(launches)
  expect(new Set(observed)).toEqual(new Set(['']))
  expect(pause.writes()).toBe(1)
})

it.skipIf(process.platform === 'darwin')(
  'removes the folder only after the running update settles',
  async () => {
    const pause = pauseSave()
    const router = launchRouter()
    await pause.entered
    const removed = router.removeAccount('saved')
    pause.resume()
    await removed
    expect(existsSync(dirname(f.profile.home))).toBe(false)
  }
)
