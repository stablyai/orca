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
import { antigravitySessionSlotRoots } from '../antigravity-session-slot-lookup'
import { antigravitySessionSlotDir } from '../antigravity-session-store'
import { ANTIGRAVITY_SESSION_STORE_HOOKS as stores } from '../antigravity-session-store-hooks'
import { credential } from '../native-account-test-fixtures'
import { AntigravityHookService } from '../hook-service'
import { profileAccounts } from './antigravity-profile-accounts'
import { runProfileLogin } from './antigravity-profile-login'
import { removeProfile } from './agy-profile-service'
import { antigravityProfileDir } from './antigravity-profile-paths'
import { forgetProfileHooks } from './agy-profile-hooks'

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

it('keeps file-backed Business and personal naming logins usable without publishing their changes', async () => {
  await fs.writeFile(join(app, token), credential('native'))
  const naming = join(data, 'naming')
  const task = ANTIGRAVITY_LAUNCH_SPEC.textTaskHome(account(), naming)!
  const business = join(data, 'antigravity-agy-chat')
  await antigravityAgyOrcaAccount.prepare!(
    { ...env(), GEMINI_HOME: business },
    { method: 'oauth-business', gcpProject: 'p', gcpLocation: 'l' }
  )
  await task.spec.account.prepare!({ ...env(), GEMINI_HOME: naming }, { method: 'oauth-personal' })
  for (const dir of [business, naming]) {
    const copy = join(dir, 'antigravity-acp', token)
    expect(await read(copy)).toEqual(credential('native'))
    await fs.writeFile(copy, credential('other'))
  }
  expect(await read(app, token)).toEqual(credential('native'))
  expect(await fs.readdir(app)).toEqual([token])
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
  const setup = { dataDirectory: data, accountHome: account(), env: env(), assertCurrent: () => {} }
  const launch = (sessionId: string, resumeNativeId?: string) =>
    stores.prepareSessionStore!({ ...setup, sessionId, resumeNativeId })
  expect((await launch('new'))?.args).toEqual(['--gemini-dir', external, '--app-data-dir', cli])
  const slot = antigravitySessionSlotDir(data, 'old')
  const db = (dir: string, id: string) => join(dir, 'conversations', `${id}.db`)
  await fs.mkdir(join(slot, 'conversations'), { recursive: true })
  await fs.writeFile(db(slot, 'parent'), 'history')
  await fs.writeFile(join(slot, token), credential('stale'))
  await fs.writeFile(join(app, token), credential('native'))
  const args = (await launch('old', 'parent'))!.args!
  expect(resolve(args[1], args[3])).toBe(slot)
  expect(await read(slot, token)).toBe(credential('native'))
  const fork = await stores.prepareCopyStore!({
    ...setup,
    sourceSessionId: 'old',
    targetSessionId: 'fork',
    providerSessionId: 'parent'
  })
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
  const pending = await stores.prepareCopyStore!({
    ...setup,
    sourceSessionId: 'old',
    providerSessionId: 'parent'
  })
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
  expect(await fs.readdir(app)).toEqual([token])
  expect(await read(app, token)).toBe(credential('native'))
  expect(
    antigravitySessionSlotRoots('D:\\data', { userHome: 'C:\\user', platform: 'win32' })
  ).toContain('C:\\user\\.gemini\\sessions')
})

async function login(subject: string) {
  const store = profileAccounts()
  const profile = await store.login()
  profile.verifyIdentity = async () => ({
    issuer: 'https://accounts.google.com',
    subject,
    email: `${subject}@example.invalid`
  })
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

it('reuses one private installation ID and reconciles hooks on first login, restart, edit and removal', async () => {
  const service = new AntigravityHookService()
  const hooks = join('config', 'hooks.json')
  await fs.writeFile(join(external, hooks), '{"user":true}')
  expect((await service.install()).state).toBe('not_installed')
  const a = await login('first')
  expect(service.getStatus().state).toBe('installed')
  const installation = await read(a.dir, cli, 'installation_id')
  expect(installation).toMatch(/^[a-f0-9-]{36}$/)
  expect(await fs.readdir(app)).toEqual([])
  await fs.writeFile(join(app, 'installation_id'), 'invalid')
  const b = await login('second')
  expect(await read(b.dir, cli, 'installation_id')).toBe(installation)
  expect(await read(app, 'installation_id')).toBe('invalid')
  forgetProfileHooks(a.dir)
  forgetProfileHooks(b.dir)
  await service.refreshManagedScripts()
  expect(service.getStatus().state).toBe('installed')
  expect((await service.installRemote(Object.create(null), '/home/remote')).state).toBe('error')
  await fs.writeFile(join(a.dir, hooks), '{"new":1}')
  expect((await service.install()).state).toBe('installed')
  expect(JSON.parse(await read(a.dir, hooks)).new).toBe(1)
  await fs.rm(join(b.dir, hooks))
  await service.refreshManagedScripts()
  expect(service.getStatus().state).toBe('partial')
  await removeProfile(b.id)
  expect(service.getStatus().state).toBe('installed')
  expect((await service.remove()).state).toBe('not_installed')
  expect(JSON.parse(await read(a.dir, hooks))).toEqual({ new: 1 })
  await fs.rename(join(a.dir, 'config'), join(a.dir, 'prior'))
  await fs.symlink(join(external, 'config'), join(a.dir, 'config'), 'junction')
  await expect(service.install()).rejects.toThrow()
  expect(await read(external, hooks)).toBe('{"user":true}')
  expect(await fs.readdir(join(external, 'config'))).toEqual(['hooks.json'])
})

it('rejects a profile swapped between validation and opening its config', async () => {
  const service = new AntigravityHookService()
  await service.install()
  const { dir } = await login('swap')
  const open = sync.openPinnedSubdirectory
  const before = join(data, 'before')
  const hooks = join(external, 'config', 'hooks.json')
  await fs.writeFile(hooks, '{"external":true}')
  vi.spyOn(sync, 'openPinnedSubdirectory').mockImplementation(async (home, parts, options) => {
    if (home === dir && parts[0] === 'config') {
      await fs.rename(dir, before)
      await fs.symlink(external, dir, 'junction')
    }
    return open(home, parts, options)
  })
  await expect(service.install()).rejects.toThrow()
  expect(await read(hooks)).toBe('{"external":true}')
})
