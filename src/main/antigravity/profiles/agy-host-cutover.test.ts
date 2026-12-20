import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as roots from '../../orca-profiles/profile-storage-paths'
import { createAgyHarness } from '../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { agyCredentialPresence } from '../agy-credential-presence'
import { agyDiscoveryHomeArgs } from '../agy-discovery-home'
import { removeAgyLoginFromAppDataDir } from '../agy-login-copy'
import * as stranded from '../agy-stranded-login'
import { ANTIGRAVITY_LAUNCH_SPEC as spec } from '../antigravity-acp-launch-spec'
import { antigravityHookService as hooks } from '../hook-service'
import {
  getAntigravityAccountService,
  repairAgyHostPointer,
  setAntigravityAccountSwitchingEnabled
} from '../native-account-host'
import * as drift from '../native-account-drift'
import * as launch from '../native-account-launch-restore'
import * as swap from '../native-account-selection-commit'
import * as linux from '../native-linux-credentials'
import * as mac from '../native-macos-credentials'
import { createAntigravityAccountUsageRecorder } from '../../rate-limits/providers/antigravity/antigravity-account-usage'
import * as usage from '../native-account-inactive-usage'
import { credential } from '../native-account-test-fixtures'
import * as files from '../native-file-credentials'
import { profileAccounts } from './antigravity-profile-accounts'
import * as paths from './antigravity-profile-paths'

let data: string
let home: string
let external: string
const target = { runtime: 'host', wslDistro: null } as const
const token = 'antigravity-oauth-token'
const read = (path: string) => fs.readFile(path, 'utf8')
const pointer = () => paths.antigravityHostPointerPath(data)
async function add(id: string, generation: number) {
  const flow = await profileAccounts().login()
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(data, id)
  await fs.writeFile(join(appDataDir, token), credential(id, generation), { mode: 0o600 })
  await flow.save(
    { id, profileDir, subject: id, email: `${id}@example.invalid`, needsReauth: false },
    undefined
  )
  return profileDir
}
beforeEach(async () => {
  data = await fs.mkdtemp(join(tmpdir(), 'agy-cutover-'))
  home = join(data, 'home')
  external = join(home, '.gemini')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  await fs.mkdir(join(external, 'config'), { recursive: true })
  await fs.writeFile(join(external, 'config', 'hooks.json'), '{"user":true}')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await fs.rm(data, { recursive: true, force: true })
})
it('keeps native login and hooks unchanged through account mutations, quota rotation and removal', async () => {
  const legacy = [
    vi.spyOn(linux, 'writeAntigravityLinuxCredential'),
    vi.spyOn(mac, 'writeAntigravityMacOSCredential'),
    vi.spyOn(drift, 'syncAntigravityDriftingAccounts'),
    vi.spyOn(launch, 'prepareAntigravityLoginForLaunch'),
    vi.spyOn(swap, 'commitAntigravityAccountSelection'),
    vi.spyOn(usage, 'recordInactiveAntigravityUsageReadings')
  ]
  const harness = await createAgyHarness(home)
  const original = await harness.tokenContents()
  const service = await getAntigravityAccountService(target)
  const a = await add('a', 1)
  const b = await add('b', 2)
  const store = profileAccounts()
  await store.edit((state) => ({
    accounts: [...state.accounts, { ...state.accounts[0], id: 'old', needsReauth: true }]
  }))
  const before = await fs.stat(pointer(), { bigint: true })
  await service.renameAccount('a', ' First ')
  await service.reorderAccounts(['a', 'old', 'b'])
  expect((await fs.stat(pointer(), { bigint: true })).ino).toBe(before.ino)
  expect((await service.listAccounts()).accounts.map((r) => r.displayName ?? r.id)).toEqual([
    'First',
    'old',
    'b'
  ])
  await hooks.install()
  await hooks.refreshManagedScripts()
  await service.selectAccount('a')
  await service.selectAccount('b')
  expect(await read(pointer())).toBe(b)
  await service.selectAccount('a')
  const cut = await harness.makeCut('chat', 'a', 'gemini-pro')
  const accountHome = { variable: 'GEMINI_HOME', path: a }
  await harness.runSwitch([
    {
      ...cut,
      home: accountHome,
      record: {
        ...cut.record,
        accountHome,
        launchedAccount: { accountHome, accountId: 'a', fence: 1 }
      }
    }
  ])
  expect(await read(pointer())).toBe(b)
  expect((await service.readSelection()).selectedAccountId).toBe('b')
  await createAntigravityAccountUsageRecorder().recordInactiveReadings!(target, [])
  await service.syncDriftingAccounts()
  expect(await service.prepareForLaunch()).toBe('b')
  const release = AGY_HOST_SELECTION.track('b')
  try {
    await expect(service.removeAccount('b')).rejects.toThrow('running')
  } finally {
    release()
  }
  expect((await service.removeAccount('b')).selectedAccountId).toBeNull()
  expect(await read(pointer())).toBe(paths.SYSTEM_DEFAULT)
  await expect(fs.stat(b)).rejects.toMatchObject({ code: 'ENOENT' })
  await service.removeAccount('old')
  const config = join(a, 'config', 'hooks.json')
  expect(await read(config)).toContain('antigravity-hook')
  await hooks.remove()
  expect(await read(config)).not.toContain('antigravity-hook')
  expect(await read(join(external, 'config', 'hooks.json'))).toBe('{"user":true}')
  expect(await harness.tokenContents()).toBe(original)
  await expect(fs.stat(join(data, 'antigravity-accounts', 'vault'))).rejects.toMatchObject({
    code: 'ENOENT'
  })
  for (const writer of legacy) {
    expect(writer).not.toHaveBeenCalled()
  }
})
it('rebuilds missing and stale pointers from committed selection on startup and reconnect', async () => {
  const dir = await add('a', 1)
  await fs.unlink(pointer())
  setAntigravityAccountSwitchingEnabled(() => true)
  await repairAgyHostPointer()
  expect(await read(pointer())).toBe(dir)
  await fs.writeFile(pointer(), 'sign-in-required')
  await Promise.all([repairAgyHostPointer(), repairAgyHostPointer()])
  expect(await read(pointer())).toBe(dir)
})
it('launches and discovers on System Default without seeding a slot or resurrecting a signed-out login', async () => {
  const restore = vi.spyOn(files, 'reconcileAbandonedAntigravityCredentialSwitch')
  const publish = vi.spyOn(stranded, 'publishStrandedAgyLogin')
  const recover = vi.spyOn(stranded, 'publishStrandedAgyLoginFromSlots')
  const app = join(external, 'antigravity-cli')
  await fs.mkdir(app)
  await fs.writeFile(join(app, token), credential('external'), { mode: 0o600 })
  await profileAccounts().select(null)
  const env = { HOME: home, USERPROFILE: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
  await spec.account.prepare(env, undefined, undefined, 'chat', undefined, undefined)
  const prepared = await spec.prepareSessionStore!({
    dataDirectory: data,
    env,
    sessionId: 'chat',
    assertCurrent: () => {}
  })
  const args = ['--gemini-dir', external, '--app-data-dir', 'antigravity-cli']
  expect(prepared?.args).toEqual(args)
  expect(await agyDiscoveryHomeArgs(join(data, 'probe'), external, { env })).toEqual(args)
  expect(await agyCredentialPresence(home, { env })).toBe('present')
  const service = await getAntigravityAccountService(target)
  expect((await service.readCurrentAccount()).currentAccount?.subject).toBe('external')
  await fs.unlink(join(app, token))
  expect((await service.readCurrentAccount()).currentAccount).toBeNull()
  const old = join(data, 'old')
  await fs.mkdir(old)
  await fs.writeFile(join(old, token), credential('old'))
  await removeAgyLoginFromAppDataDir(old, home)
  expect(await agyCredentialPresence(home, { env })).toBe('absent')
  expect((await fs.readdir(app)).sort()).toEqual([])
  expect((await fs.readdir(data)).sort()).toEqual(['antigravity-profiles', 'home', 'old'])
  for (const writer of [publish, recover, restore]) {
    expect(writer).not.toHaveBeenCalled()
  }
})
