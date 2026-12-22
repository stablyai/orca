import * as backend from '../native-credential-backend'
import * as native from '../native-file-credentials'
import { resolveAgyProfileLaunch } from './agy-profile-launch'
import { stripAntigravitySessionSlotDir } from '../antigravity-session-slot-cleanup'
import * as sync from '../antigravity-orca-home-config-sync'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as roots from '../../orca-profiles/profile-storage-paths'
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from '../agy-discovery-home'
import { agyCredentialPresence } from '../agy-credential-presence'
import { antigravityAgyOrcaAccount } from '../antigravity-agy-orca-home'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../antigravity-acp-launch-spec'
import {
  prepareAntigravitySlotResumeForTerminal,
  antigravitySessionSlotRoots
} from '../antigravity-session-slot-lookup'
import { antigravitySessionSlotDir } from '../antigravity-session-store'
import { ANTIGRAVITY_SESSION_STORE_HOOKS as stores } from '../antigravity-session-store-hooks'
import { credential } from '../native-account-test-fixtures'
import { AntigravityHookService, readAntigravityHookStatus, profileHooks } from '../hook-service'
import { profileAccounts } from './antigravity-profile-accounts'
import { runProfileLogin } from './antigravity-profile-login'
import { removeProfile } from './agy-profile-service'
import { antigravityProfileDir } from './antigravity-profile-paths'
import { verified } from './agy-profile-hooks'

vi.mock('./agy-isolation-capability', () => ({
  probeAgyIsolationCapability: async () => ({
    status: 'supported',
    binaryPath: 'agy',
    supportsUnified: true
  })
}))
let data: string, home: string, external: string, app: string
const token = 'antigravity-oauth-token'
const read = (...path: string[]) => fs.readFile(join(...path), 'utf8')
const env = () => ({ HOME: home, USERPROFILE: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' })
const account = () => ({ variable: 'GEMINI_HOME', path: external })
const cli = 'antigravity-cli'
const businessAuth = { method: 'oauth-business', gcpProject: 'p', gcpLocation: 'l' } as const
const gateway = 'https://gateway.invalid'
const setup = () => ({
  dataDirectory: data,
  accountHome: account(),
  env: env(),
  assertCurrent: () => {}
})
const oldSlot = () => antigravitySessionSlotDir(data, 'old')
const db = (dir: string, id = 'parent') => join(dir, 'conversations', `${id}.db`)
async function seed(dir: string) {
  await fs.mkdir(join(dir, 'conversations'), { recursive: true })
  await fs.writeFile(db(dir), 'history')
}
beforeEach(async () => {
  data = await fs.mkdtemp(join(tmpdir(), 'agy-boundary-'))
  home = join(data, 'user')
  external = join(home, '.gemini')
  app = join(external, cli)
  for (const [key, value] of Object.entries(env())) {
    vi.stubEnv(key, value)
  }
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  await fs.mkdir(app, { recursive: true })
  await fs.mkdir(join(external, 'config'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(data, { recursive: true, force: true })
})

it('copies the desktop unified login for Business and naming without publishing changes', async () => {
  vi.spyOn(backend, 'readAntigravityHostKeyring').mockResolvedValue(null)
  vi.spyOn(native, 'antigravityUsesFileStoreAsync').mockImplementation(
    async (env) => env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === '1'
  )
  const desktop = { ...env(), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0' }
  const active = `${token}-unified`
  await fs.writeFile(join(external, 'antigravity-unified-session'), '')
  await fs.writeFile(join(app, token), credential('stale'))
  const config = join(external, 'config', 'config.json')
  await fs.writeFile(config, JSON.stringify({ gateway: { url: gateway } }))
  const probe = await agyDiscoveryHomeArgs(data, external, { env: desktop })
  expect(await fs.readdir(join(probe[1], cli))).not.toContain(token)
  await fs.rm(config)
  await expect(
    agyDiscoveryHomeArgs(join(data, 'google'), external, { env: desktop })
  ).rejects.toThrow('switching accounts')
  await fs.writeFile(join(app, active), credential('native'))
  const naming = join(data, 'naming')
  const task = ANTIGRAVITY_LAUNCH_SPEC.textTaskHome(account(), naming)!
  const business = join(data, 'antigravity-agy-chat')
  await antigravityAgyOrcaAccount.prepare!({ ...desktop, GEMINI_HOME: business }, businessAuth)
  await task.spec.account.prepare!(
    { ...desktop, GEMINI_HOME: naming },
    { method: 'oauth-personal' }
  )
  for (const dir of [business, naming]) {
    const copy = join(dir, 'antigravity-acp', active)
    expect(await read(copy)).toEqual(credential('native'))
    await fs.writeFile(copy, credential('other'))
  }
  expect(await read(app, active)).toBe(credential('native'))
  expect(await read(app, token)).toBe(credential('stale'))
})

it('isolates discovery writes, excludes the gateway and leaves an absent login absent', async () => {
  await fs.writeFile(join(external, 'config', 'config.json'), '{"gateway":"private"}')
  await fs.mkdir(join(external, 'skills'))
  const folder = await agyDiscoveryFolder(data)
  const args = await agyDiscoveryHomeArgs(folder.path, external, {
    includeUserGatewayConfig: false,
    env: env()
  })
  const probe = join(folder.path, 'agy-home')
  expect(args).toEqual(['--gemini-dir', probe, '--app-data-dir', cli])
  expect(await fs.readdir(join(probe, 'config'))).toEqual([])
  expect(await fs.readdir(probe)).not.toContain('skills')
  await fs.writeFile(join(probe, cli, token), credential('other'))
  await folder.remove()
  expect(await agyCredentialPresence(home, { env: env() })).toBe('absent')
  expect(await fs.readdir(app)).toEqual([])
})

it('resumes and forks a committed old slot without moving history or writing back login files', async () => {
  const input = setup()
  const launch = (sessionId: string, resumeNativeId?: string) =>
    stores.prepareSessionStore!({ ...input, sessionId, resumeNativeId })
  expect((await launch('new'))?.args).toEqual(['--gemini-dir', external, '--app-data-dir', cli])
  const slot = oldSlot()
  await seed(slot)
  await fs.writeFile(join(slot, token), credential('stale'))
  await fs.writeFile(join(app, token), credential('native'))
  const id = join(app, 'installation_id')
  await fs.writeFile(id, '01234567-1234-1234-1234-123456789abc')
  const args = (await launch('old', 'parent'))!.args!
  await launch('old', 'parent')
  await fs.writeFile(id, 'abcdef01-1234-1234-1234-123456789abc')
  await launch('old', 'parent')
  await fs.rm(id)
  expect(resolve(args[1], args[3])).toBe(slot)
  expect(await read(slot, token)).toBe(credential('native'))
  await fs.rm(join(app, token))
  Object.assign(input.env, { AGY_LLM_GATEWAY_URL: gateway })
  await launch('old', 'parent')
  expect(await fs.readdir(slot)).not.toContain(token)
  const parent = { ...input, sourceSessionId: 'old', providerSessionId: 'parent' }
  const fork = await stores.prepareCopyStore!({ ...parent, targetSessionId: 'fork' })
  const dest = antigravitySessionSlotDir(data, 'fork')
  try {
    expect(await read(db(dest, 'parent'))).toBe('history')
    await expect(fork.finalize('parent')).rejects.toThrow()
    await expect(fork.finalize('missing')).rejects.toThrow()
    await fs.writeFile(db(dest, 'child'), 'forked')
    await fork.finalize('child')
  } finally {
    await fork.cleanup()
  }
  expect(await fs.readdir(dest)).not.toContain(token)
  await launch('fork', 'child')
  expect(await read(db(dest, 'child'))).toBe('forked')
  const pending = await stores.prepareCopyStore!(parent)
  const temporary = resolve(pending.args[1], pending.args[3])
  try {
    await fs.writeFile(db(temporary, 'unbound'), 'copy')
    await pending.finalize('unbound')
  } finally {
    await pending.cleanup()
  }
  await launch('adopted', 'unbound')
  expect(await read(db(antigravitySessionSlotDir(data, 'adopted'), 'unbound'))).toBe('copy')
  expect(await read(db(slot, 'parent'))).toBe('history')
  expect(await fs.readdir(app)).toEqual(
    process.platform === 'win32' ? [] : ['mcp_oauth_tokens.json']
  )
  expect(
    antigravitySessionSlotRoots('D:\\data', { userHome: 'C:\\user', platform: 'win32' })
  ).toContain('C:\\user\\.gemini\\sessions')
})

async function login(subject: string) {
  const store = profileAccounts()
  const profile = await store.login()
  await runProfileLogin(
    profile,
    { command: 'agy', env: env() },
    new AbortController().signal,
    async (_, __, dir) => {
      await fs.writeFile(join(dir, cli, token), credential(subject), { mode: 0o600 })
      return null
    },
    () => {}
  )
  const id = (await store.read()).selectedAccountId!
  return { id, dir: antigravityProfileDir(data, id) }
}

it.skipIf(process.platform === 'win32')(
  'cleans saved hooks before reporting a host removal error',
  async () => {
    const service = new AntigravityHookService()
    await service.install()
    const { dir } = await login('saved')
    const hooks = () => read(dir, 'config', 'hooks.json').then(JSON.parse)
    const savedSettings = () => read(dir, cli, 'settings.json').then(JSON.parse)
    expect(await hooks()).toHaveProperty('orca-status')
    expect(await savedSettings()).toHaveProperty('title')
    const settings = join(app, 'settings.json')
    const original = await read(settings)
    await fs.rename(settings, join(home, 'settings.json'))
    await fs.symlink(join(home, 'settings.json'), settings)
    await expect(service.remove()).rejects.toThrow('Refusing to modify symlinked settings')
    expect(await read(settings)).toBe(original)
    expect(await hooks()).not.toHaveProperty('orca-status')
    expect(await savedSettings()).not.toHaveProperty('title')
  }
)

it('reports incomplete changes but keeps host hooks working with a damaged account list', async () => {
  const service = new AntigravityHookService()
  await service.install()
  const { dir } = await login('saved')
  const list = join(data, 'antigravity-profiles', '.accounts.json')
  const accounts = await read(list)
  await fs.writeFile(list, '{')
  const failure = 'Could not update hooks for saved Antigravity accounts'
  await expect(service.remove()).rejects.toThrow(failure)
  expect((await readAntigravityHookStatus()).managedHooksPresent).toBe(false)
  expect(JSON.parse(await read(dir, 'config', 'hooks.json'))).toHaveProperty('orca-status')
  await expect(service.install()).rejects.toThrow(failure)
  expect((await readAntigravityHookStatus()).managedHooksPresent).toBe(true)
  const file = join(external, 'config', 'hooks.json')
  const raw = await read(file)
  const stale = JSON.parse(raw)
  stale['orca-status'].PreInvocation[0].command = '/old/.orca/agent-hooks/antigravity-hook.sh'
  await fs.writeFile(file, `${JSON.stringify(stale, null, 2)}\n`)
  await service.refreshManagedScripts()
  expect(await read(file)).toBe(raw)
  await fs.writeFile(list, accounts)
  expect((await service.remove()).state).toBe('not_installed')
})

it('respects a removed host title on first login and later installs', async () => {
  const service = new AntigravityHookService()
  await service.install()
  await fs.writeFile(join(app, 'settings.json'), '{}')
  const { dir } = await login('opted-out')
  const settings = () => read(dir, cli, 'settings.json').then(JSON.parse)
  expect(await settings()).not.toHaveProperty('title')
  await service.install()
  expect(await settings()).not.toHaveProperty('title')
})

it('reuses one private installation ID and reconciles hooks on first login, restart, edit and removal', async () => {
  const service = new AntigravityHookService()
  const hooks = join('config', 'hooks.json')
  await fs.writeFile(join(external, hooks), '{"user":true}')
  expect((await service.install()).state).toBe('installed')
  const title = async (dir: string) => JSON.parse(await read(dir, cli, 'settings.json')).title
  expect(await title(external)).toBeDefined()
  const a = await login('first')
  expect((await readAntigravityHookStatus()).state).toBe('installed')
  if (process.platform !== 'win32') {
    const db = 'conversation_summaries.db'
    expect(await fs.readlink(join(a.dir, cli, db))).toBe(join(app, db))
  }
  const installation = await read(a.dir, cli, 'installation_id')
  expect(installation).toMatch(/^[a-f0-9-]{36}$/)
  expect(await title(a.dir)).toEqual(await title(external))
  expect(await fs.readdir(app)).not.toContain('installation_id')
  await fs.writeFile(join(app, 'installation_id'), 'invalid')
  const b = await login('second')
  expect(await read(b.dir, cli, 'installation_id')).toBe(installation)
  expect(await read(app, 'installation_id')).toBe('invalid')
  verified.delete(a.dir)
  verified.delete(b.dir)
  expect((await readAntigravityHookStatus()).state).toBe('installed')
  await fs.writeFile(join(a.dir, hooks), '{"new":1}')
  expect((await service.install()).state).toBe('installed')
  expect(JSON.parse(await read(a.dir, hooks)).new).toBe(1)
  await fs.rm(join(b.dir, hooks))
  expect((await readAntigravityHookStatus()).state).toBe('partial')
  const shared = join(app, 'mcp_oauth_tokens.json')
  if (process.platform !== 'win32') {
    expect(await fs.readlink(join(b.dir, cli, 'mcp_oauth_tokens.json'))).toBe(shared)
    await fs.writeFile(shared, 'retained')
  }
  await removeProfile(b.id)
  if (process.platform !== 'win32') {
    expect(await read(shared)).toBe('retained')
  }
  expect((await readAntigravityHookStatus()).state).toBe('installed')
  expect((await service.remove()).state).toBe('not_installed')
  expect(JSON.parse(await read(a.dir, hooks))).toEqual({ new: 1 })
  expect(await title(external)).toBeUndefined()
  expect(await title(a.dir)).toBeUndefined()
  expect(JSON.parse(await read(external, hooks))).toEqual({ user: true })
  const prior = await read(external, hooks)
  await fs.rename(join(a.dir, 'config'), join(a.dir, 'prior'))
  await fs.symlink(join(external, 'config'), join(a.dir, 'config'), 'junction')
  await expect(profileHooks.reconcile('install')).rejects.toThrow()
  expect(await read(external, hooks)).toBe(prior)
  expect((await fs.readdir(join(external, 'config'))).sort()).toEqual([
    'hooks.json',
    'hooks.json.bak'
  ])
})

it('reuses verified hooks and retains no installation content after a cancelled install', async () => {
  const { dir } = await login('refresh')
  await profileHooks.reconcile('install')
  expect((await profileHooks.reconcile('refresh')).state).toBe('installed')
  expect((await profileHooks.reconcile('install')).state).toBe('installed')
  await fs.writeFile(join(dir, 'config', 'hooks.json'), JSON.stringify({ pad: 'x'.repeat(65536) }))
  await profileHooks.reconcile('refresh')
  await profileHooks.reconcile('install', { shouldContinue: () => false })
  expect(verified.get(dir)).toBeDefined()
  expect(verified.get(dir)).not.toHaveProperty('install')
})

it('rejects a profile swapped between validation and opening its config', async () => {
  const service = new AntigravityHookService()
  await service.install()
  const { dir } = await login('swap')
  const open = sync.openPinnedSubdirectory
  const before = join(data, 'before')
  const hooks = join(external, 'config', 'hooks.json')
  await fs.writeFile(hooks, '{"external":true}')
  vi.spyOn(sync, 'openPinnedSubdirectory').mockImplementation(
    async (home, parts, options, verify) => {
      if (home === dir && parts[0] === 'config') {
        await fs.rename(dir, before)
        await fs.symlink(external, dir, 'junction')
      }
      return open(home, parts, options, verify)
    }
  )
  await expect(profileHooks.reconcile('install')).rejects.toThrow()
  expect(await read(hooks)).toBe('{"external":true}')
})

it('hands slot-only history to the actual default terminal launcher', async () => {
  const slot = oldSlot()
  await seed(slot)
  vi.stubEnv('AGY_LLM_GATEWAY_URL', gateway)
  const filePath = join(slot, 'brain', 'parent', '.system_generated', 'logs', 'transcript.jsonl')
  const resume = () => prepareAntigravitySlotResumeForTerminal({ dataDirectory: data, filePath })
  expect(await resume()).toBe(true)
  expect(await resume()).toBe(false)
  const args = ['--conversation', 'parent']
  const launch = await resolveAgyProfileLaunch(data, 'default', args, env(), process.execPath)
  expect(launch.args.slice(4)).toEqual(['--conversation', 'parent'])
  expect(await read(launch.args[1], launch.args[3], 'conversations', 'parent.db')).toBe('history')
  expect(await fs.readdir(app)).toEqual(
    process.platform === 'win32' ? [] : ['mcp_oauth_tokens.json']
  )
})

it('rejects mismatched host pins before resume and copy', async () => {
  const input = { ...setup(), env: { HOME: data, USERPROFILE: data } }
  await expect(
    stores.prepareSessionStore!({ ...input, sessionId: 'old', resumeNativeId: 'parent' })
  ).rejects.toThrow()
  await expect(
    stores.prepareCopyStore!({ ...input, sourceSessionId: 'old', providerSessionId: 'parent' })
  ).rejects.toThrow()
  expect(await fs.readdir(app)).toEqual([])
})

it('stages both managed discovery directories and excludes gateway settings', async () => {
  const { dir } = await login('managed')
  const config = join(dir, 'config', 'config.json')
  await fs.mkdir(join(dir, 'config'), { recursive: true })
  await fs.writeFile(config, '{"gateway":true}')
  const spec = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.specFor({ ...account(), path: dir })!
  const listing = spec.modelDiscovery
  if (listing?.kind !== 'session') {
    throw new Error('Missing discovery')
  }
  const run = await agyDiscoveryFolder(data)
  const args = await listing.argsInSessionFolder!(
    run.path,
    spec.args({ fullAccess: false, pluginDirs: [] }),
    env(),
    { antigravityChatAuth: { method: 'gemini-api-key' } }
  )
  const probe = join(run.path, 'agy-home')
  expect(args).toEqual(['acp', '--gemini-dir', probe, '--app-data-dir', cli])
  expect(await fs.readdir(join(probe, 'config'))).toEqual([])
  expect(await read(probe, cli, token)).toBe(credential('managed'))
  await fs.writeFile(join(probe, 'config', 'config.json'), '{}')
  expect(await read(config)).toBe('{"gateway":true}')
  await run.remove()
})

it('rejects linked Business destinations and clears invalid stale logins', async () => {
  const managed = join((await login('managed')).dir, cli)
  const business = join(data, 'antigravity-agy-chat')
  const dest = join(business, 'antigravity-acp')
  const launch = { ...env(), GEMINI_HOME: business, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0' }
  const prepare = () => antigravityAgyOrcaAccount.prepare!(launch, businessAuth)
  await fs.symlink(external, business, 'junction')
  await expect(prepare()).rejects.toThrow()
  expect(await fs.readdir(external)).not.toContain('antigravity-acp')
  await fs.unlink(business)
  await fs.mkdir(business)
  for (const target of [app, managed]) {
    const snapshot = async () =>
      Promise.all(
        (await fs.readdir(target)).sort().map(async (name) => {
          const path = join(target, name)
          const entry = await fs.lstat(path)
          return [
            name,
            entry.mode,
            entry.isSymbolicLink() ? await fs.readlink(path) : await read(path)
          ]
        })
      )
    await fs.writeFile(join(target, token), credential('native'))
    await fs.writeFile(join(target, `${token}-unified`), 'other')
    const before = await snapshot()
    const mode = (await fs.stat(target)).mode
    await fs.symlink(target, dest, 'junction')
    await expect(prepare()).rejects.toThrow()
    expect(await snapshot()).toEqual(before)
    expect((await fs.stat(target)).mode).toBe(mode)
    await fs.unlink(dest)
  }
  await prepare()
  expect(launch.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
  await fs.writeFile(join(app, token), '{')
  await expect(prepare()).rejects.toThrow()
  expect(await fs.readdir(dest)).not.toContain(token)
})

it('detaches shared directories, preserves marker time and strips only copied MCP secrets', async () => {
  const slot = oldSlot()
  const launch = () =>
    stores.prepareSessionStore!({ ...setup(), sessionId: 'old', resumeNativeId: 'parent' })
  const marker = join('cache', 'antigravity-keyring-unavailable')
  const mcp = 'mcp_oauth_tokens.json'
  await seed(slot)
  await fs.mkdir(join(app, 'cache'))
  await fs.writeFile(join(app, marker), '')
  await fs.writeFile(join(app, mcp), 'private')
  await fs.writeFile(join(app, token), credential('native'))
  const names = ['plugin_data', 'plugin_bin', 'skills', 'mcp']
  for (const name of names) {
    await fs.symlink(app, join(slot, name), 'junction')
  }
  await launch()
  expect((await fs.readdir(slot)).filter((n) => names.includes(n))).toEqual([])
  expect(
    Math.abs(
      (await fs.stat(join(slot, marker))).mtimeMs - (await fs.stat(join(app, marker))).mtimeMs
    )
  ).toBeLessThan(2)
  expect(await read(slot, mcp)).toBe('private')
  await stripAntigravitySessionSlotDir(slot, home)
  expect(await fs.readdir(slot)).not.toContain(mcp)
  await launch()
  await fs.rm(join(app, token))
  await expect(launch()).rejects.toThrow()
  expect(await fs.readdir(slot)).not.toContain(mcp)
  await fs.writeFile(join(app, token), credential('native'))
  await fs.writeFile(join(slot, mcp), 'local')
  await launch()
  await stripAntigravitySessionSlotDir(slot, home)
  expect(await read(slot, mcp)).toBe('local')
  vi.mocked(gate.agyProfileRoutingEnabled).mockReturnValue(false)
  const path = join(slot, '.orca-mcp-copy')
  await fs.mkdir(path)
  await stripAntigravitySessionSlotDir(slot, home)
  expect(await read(slot, mcp)).toBe('local')
  await fs.rmdir(path)
  await fs.symlink(app, path, 'junction')
  await stripAntigravitySessionSlotDir(slot, home)
  expect(await read(slot, mcp)).toBe('local')
})

it('rejects migrating and hard-linked canonical fork sources before staging', async () => {
  await seed(app)
  await fs.writeFile(join(app, token), credential('native'))
  const parent = { ...setup(), sourceSessionId: 'missing', providerSessionId: 'parent' }
  const fork = () => stores.prepareCopyStore!({ ...parent, targetSessionId: 'old' })
  const marker = `${db(app)}.migrating`
  await fs.writeFile(marker, '')
  await expect(fork()).rejects.toThrow(/database/)
  await fs.rm(marker)
  await fs.link(db(app), join(app, 'alias'))
  await expect(fork()).rejects.toThrow(/database/)
  await expect(fs.stat(oldSlot())).rejects.toMatchObject({ code: 'ENOENT' })
})
