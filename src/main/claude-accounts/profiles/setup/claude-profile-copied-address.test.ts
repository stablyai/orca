import * as files from '../../../filesystem/merged-directory-link'
import * as publication from '../../../plugins/installation/plugin-atomic-file-write'
import {
  chmodSync,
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

const setupFailed = { reason: 'claudeAccountSetupFailed' }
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
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  prepareClaudeProfileDirectory(dataRoot, profile, userHome)()
  writeFileSync(join(dirname(marker), 'settings-sync.json'), '{}')
  const write = (env = {}) =>
    writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: address, ...env } }))
  write()
  const read = () => JSON.parse(readFileSync(file, 'utf8')).env.ANTHROPIC_BASE_URL
  return { selected: 'saved', defaults: {}, dataRoot, userHome, profile, file, marker, write, read }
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
      activeClaudeManagedAccountId: f.selected,
      agentDefaultEnv: { claude: f.defaults },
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
  const pending = join(dirname(f.marker), 'address-pending.json')
  writeFileSync(pending, JSON.stringify({ address, source: 'settings.json' }))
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
      await expect(router.prepareLaunch()).rejects.toMatchObject(setupFailed)
      await expect(router.prepareAccount('saved', 'launch')).rejects.toMatchObject(setupFailed)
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
    const launch = router.prepareLaunch()
    await pause.entered
    const removed = router.removeAccount('saved')
    pause.resume()
    await Promise.all([removed, launch])
    expect(existsSync(dirname(f.profile.home))).toBe(false)
  }
)

it.each(['link', 'foreign', 'missing'])(
  'skips a home without exclusive ownership (%s)',
  async (kind) => {
    const owner = join(dirname(f.marker), 'profile.json')
    if (kind === 'link') {
      const dir = join(f.userHome, '.claude')
      rmSync(dir, { recursive: true })
      symlinkSync(f.profile.home, dir, 'junction')
    } else if (kind === 'foreign') {
      writeFileSync(owner, JSON.stringify({ version: 1, accountId: 'other', runtime: 'host' }))
    } else {
      rmSync(owner)
    }
    await launchRouter().checkAddress('saved')
    expect(f.read()).toBe(address)
    expect(existsSync(f.marker)).toBe(false)
  }
)

it('prepares the account selected during an update', async () => {
  const other = describeClaudeProfile(f.dataRoot, 'other', f.profile.target)
  prepareClaudeProfileDirectory(f.dataRoot, other, f.userHome)()
  const file = join(other.home, 'settings.json')
  writeFileSync(file, readFileSync(f.file))
  const pause = pauseSave()
  const launch = launchRouter().prepareLaunch()
  await pause.entered
  f.selected = 'other'
  pause.resume()
  expect((await launch).configDir).toBe(other.home)
  expect(JSON.parse(readFileSync(file, 'utf8')).env.ANTHROPIC_BASE_URL).toBe('')
})

it('moves on to the account selected while the previous one failed its check', async () => {
  const other = describeClaudeProfile(f.dataRoot, 'other', f.profile.target)
  prepareClaudeProfileDirectory(f.dataRoot, other, f.userHome)()
  const write = publication.writePluginFileAtomically
  vi.spyOn(publication, 'writePluginFileAtomically').mockImplementation(async (path, ...rest) => {
    if (!path.startsWith(dirname(f.profile.home))) {
      return write(path, ...rest)
    }
    f.selected = 'other'
    throw Object.assign(new Error('unavailable'), { code: 'EIO' })
  })
  expect((await launchRouter().prepareLaunch()).configDir).toBe(other.home)
  expect(f.read()).toBe(address)
})

it.each(['EIO', 'EBUSY'])('stops if a write leaves the unpaired address (%s)', async (code) => {
  vi.spyOn(publication, 'writePluginFileAtomically').mockImplementation(async () => {
    const error = Object.assign(new Error('unavailable'), { code })
    if (code === 'EIO') {
      vi.spyOn(files, 'lstatIfPresent').mockRejectedValueOnce(error)
    }
    throw error
  })
  await expect(launchRouter().prepareLaunch()).rejects.toMatchObject(setupFailed)
  expect(f.read()).toBe(address)
})

function onRead(path: string, count: number, action: () => void) {
  const stat = files.lstatIfPresent
  vi.spyOn(files, 'lstatIfPresent').mockImplementation(async (file) => {
    if (file === path && --count === 0) {
      action()
    }
    return stat(file)
  })
}

it('retries a transient settings read error on the next launch', async () => {
  onRead(f.file, 1, () => {
    throw Object.assign(new Error('unavailable'), { code: 'EIO' })
  })
  const router = launchRouter()
  await router.prepareLaunch()
  expect(f.read()).toBe(address)
  await router.prepareLaunch()
  expect(f.read()).toBe('')
})

it('honors an address restored by another process during the save', async () => {
  const state = join(f.profile.home, '.claude.json')
  writeFileSync(state, '{}')
  onRead(state, 2, () => writeFileSync(f.marker, '{}'))
  await launchRouter().checkAddress('saved')
  expect(f.read()).toBe(address)
  expect(readFileSync(f.marker, 'utf8')).toBe('{}')
})

it('respects Claude launch environment overrides', async () => {
  f.defaults = { CLAUDE_CODE_USE_BEDROCK: '1' }
  await launchRouter().checkAddress('saved')
  expect(f.read()).toBe(address)
  expect(existsSync(f.marker)).toBe(false)
  f.defaults = { ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: 'inherited' }
  await launchRouter({ ANTHROPIC_API_KEY: 'set' }).checkAddress('saved')
  expect(f.read()).toBe('')
})

it('handles a failed startup enumeration', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(launchRouter(), 'savedAccounts').mockImplementation(() => {
    throw new Error('unavailable')
  })
  await new Promise((resolve) => setImmediate(resolve))
  expect(warn).toHaveBeenCalledTimes(1)
})

it('parses unchanged account state once while checking a replacement', async () => {
  const raw = JSON.stringify({ numStartups: 357 })
  writeFileSync(join(f.profile.home, '.claude.json'), raw)
  const parse = vi.spyOn(JSON, 'parse')
  await launchRouter().checkAddress('saved')
  expect(parse.mock.calls.filter(([text]) => text === raw)).toHaveLength(1)
})
