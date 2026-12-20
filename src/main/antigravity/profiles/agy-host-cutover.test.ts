import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as roots from '../../orca-profiles/profile-storage-paths'
import { createAgyHarness } from '../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { pinAgyCommand } from './agy-terminal-routing'
import { pinnedProfile } from './agy-profile-launch'
import { profileBackups, profileSignedOut } from './agy-profile-service'
import * as durable from '../../filesystem/durable-file-write'
import { antigravitySessionSlotDir } from '../antigravity-session-store'
import { stageAntigravitySessionMigration } from '../antigravity-session-migration'
import { profileHistorySource } from './antigravity-profile-session'
import { AgyAccountSelection, AGY_HOST_SELECTION } from '../agy-account-selection'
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
  await expect(fs.stat(join(b, 'antigravity-cli', token))).rejects.toMatchObject({ code: 'ENOENT' })
  await service.removeAccount('old')
  expect(await read(join(external, 'config', 'hooks.json'))).toBe('{"user":true}')
  expect(await harness.tokenContents()).toBe(original)
  await expect(fs.stat(join(data, 'antigravity-accounts', 'vault'))).rejects.toMatchObject({
    code: 'ENOENT'
  })
  for (const writer of legacy) {
    expect(writer).not.toHaveBeenCalled()
  }
})
it('reads the native login only on System Default', async () => {
  const app = join(external, 'antigravity-cli')
  await fs.mkdir(app)
  await fs.writeFile(join(app, token), credential('external'), { mode: 0o600 })
  await profileAccounts().select(null)
  const service = await getAntigravityAccountService(target)
  expect((await service.readCurrentAccount()).currentAccount?.subject).toBe('external')
  await fs.unlink(join(app, token))
  expect((await service.readCurrentAccount()).currentAccount).toBeNull()
})

vi.mock('node:fs/promises', async (orig) => ({ ...(await orig<typeof fs>()) }))
const metadata = () => join(paths.antigravityProfilesRoot(data), '.accounts.json')
function interceptWrite(
  before: (path: string, body: durable.DurableFilePayload) => Promise<void> | void
) {
  const write = durable.writeFileDurable
  return vi.spyOn(durable, 'writeFileDurable').mockImplementation(async (...args) => {
    await before(args[1], args[2])
    return write(...args)
  })
}
it('keeps the history readable and retries interrupted credential cleanup after restart', async () => {
  const dir = await add('a', 1)
  const service = await getAntigravityAccountService(target)
  const slot = antigravitySessionSlotDir(dir, 'chat')
  for (const file of ['conversations', 'brain/old']) {
    await fs.mkdir(join(slot, file), { recursive: true, mode: 0o700 })
  }
  await fs.writeFile(join(slot, 'conversations', 'old.db'), 'chat')
  await fs.writeFile(join(slot, 'brain', 'old', 'plan'), 'plan')
  await fs.writeFile(join(slot, token), 'copy')
  const unlink = fs.unlink
  const fail = vi.spyOn(fs, 'unlink').mockImplementation(async (path) => {
    if (String(path).endsWith(token)) {
      throw new Error('busy')
    }
    return unlink(path)
  })
  await expect(service.removeAccount('a')).rejects.toThrow('busy')
  fail.mockRestore()
  await expect(pinnedProfile(data, 'a', home)).rejects.toThrow('unavailable')
  await repairAgyHostPointer()
  expect((await service.listAccounts()).accounts).toEqual([])
  await expect(pinnedProfile(data, 'a', home)).rejects.toThrow('unavailable')
  await expect(read(join(slot, token))).rejects.toMatchObject({ code: 'ENOENT' })
  const next = await add('b', 2)
  const source = await profileHistorySource(
    next,
    data,
    home,
    'old',
    antigravitySessionSlotDir(data, 'chat')
  )
  const reopened = antigravitySessionSlotDir(next, 'chat')
  await stageAntigravitySessionMigration(source, reopened, 'old', false, process.platform)
  await expect(read(join(reopened, token))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await read(join(reopened, 'conversations', 'old.db'))).toBe('chat')
  expect(await read(join(reopened, 'brain', 'old', 'plan'))).toBe('plan')
})

it('keeps the original account on failed retirement publication and fences late registrations', async () => {
  const dir = await add('a', 1)
  const service = await getAntigravityAccountService(target)
  const failure = interceptWrite((path) => {
    if (path === metadata()) {
      throw new Error('rename denied')
    }
  })
  await expect(service.removeAccount('a')).rejects.toThrow('rename denied')
  failure.mockRestore()
  expect(await pinnedProfile(data, 'a', home)).toBe(dir)
  let release: (() => void) | undefined
  const late = interceptWrite((path) => {
    if (path === metadata()) {
      release = AGY_HOST_SELECTION.track('a')
    }
  })
  try {
    await expect(service.removeAccount('a')).rejects.toThrow('running')
    await expect(pinnedProfile(data, 'a', home)).rejects.toThrow('unavailable')
    expect(await read(join(dir, 'antigravity-cli', token))).toBe(credential('a'))
  } finally {
    release?.()
    late.mockRestore()
  }
  await repairAgyHostPointer()
  expect((await service.listAccounts()).accounts).toEqual([])
})

it.each([100, 1000])(
  'pins the committed account during %i concurrent startup and reconnect repairs',
  async (size) => {
    const b = await add('b', 2)
    const a = await add('a', 1)
    const pin = () => pinAgyCommand('agy', 'posix', data)
    for (const stale of [false, true]) {
      await (stale ? fs.writeFile(pointer(), b) : fs.unlink(pointer()))
      const started = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const spy = interceptWrite(async (path) => {
        if (path === pointer()) {
          started.resolve()
          await resume.promise
        }
      })
      setAntigravityAccountSwitchingEnabled(() => true)
      const repairs = Array.from({ length: size }, () => repairAgyHostPointer())
      expect(new Set(repairs).size).toBe(1)
      await started.promise
      const pinned = pin()
      resume.resolve()
      await Promise.all(repairs)
      expect(await pinned).toContain('id:a')
      expect(await read(pointer())).toBe(a)
      await repairAgyHostPointer()
      expect(spy.mock.calls.filter((c) => c[1] === pointer())).toHaveLength(1)
      spy.mockRestore()
    }
    let failed = false
    interceptWrite((path, body) => {
      if (path === pointer() && body === b && !failed) {
        failed = true
        throw new Error('interrupted')
      }
    })
    await profileAccounts().select('b')
    expect(failed).toBe(true)
    expect([await read(pointer()), AGY_HOST_SELECTION.current()]).toEqual([b, 'b'])
  }
)

it('records late evidence against the original profile and restores failed automatic switches', async () => {
  const h = await createAgyHarness(home)
  const a = await add('a', 1)
  const b = await add('b', 2)
  const cut = async (id: string, path: string) => {
    const entry = await h.makeCut(`chat-${id}`, id, 'gemini-pro')
    const accountHome = { variable: 'GEMINI_HOME', path }
    return {
      ...entry,
      home: accountHome,
      record: {
        ...entry.record,
        accountHome,
        launchedAccount: { accountHome, accountId: id, fence: 1 }
      }
    }
  }
  await h.runSwitch([await cut('a', a)])
  expect(h.settings().accountCooldowns?.antigravity).toHaveProperty(['v1:m:a:a.gemini'])
  await h.runSwitch([await cut('b', b)])
  expect(await read(pointer())).toBe(b)
  await add('c', 3)
  await profileAccounts().select('b')
  const retry = await cut('b', b)
  const fail = interceptWrite((path) => {
    if (path === metadata()) {
      throw new Error('full')
    }
  })
  await expect(h.runSwitch([retry])).rejects.toThrow('full')
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
  expect(await read(pointer())).toBe(b)
  fail.mockRestore()
  await h.runSwitch([retry])
  expect(AGY_HOST_SELECTION.current()).toBe('c')
})

it('persists rejection for this login without moving the switch revision', async () => {
  const a = await add('a', 1)
  await add('b', 2)
  await profileAccounts().select('a')
  const { revision, byId } = await profileAccounts().read()
  expect(await profileSignedOut('a', byId.get('a')!.updatedAt)).toBe(true)
  const persisted = await read(metadata())
  expect(JSON.parse(persisted).revision).toBe(revision)
  await fs.writeFile(metadata(), persisted)
  await profileAccounts().select('b')
  expect((await profileBackups(new Set(), 1))?.backups).toEqual([])
  const flow = await profileAccounts().login('a')
  await fs.writeFile(join(a, 'antigravity-cli', token), credential('a', 3))
  await flow.save({ ...flow.account!, needsReauth: false }, flow.account)
  expect((await profileBackups(new Set(), 1))?.backups.map((b) => b.account.id)).toEqual(['a'])
})

it.each([100, 1000])(
  'bounds credential reads, rejection state and exit work for %i accounts',
  async (size) => {
    const root = paths.antigravityProfilesRoot(data)
    const ids = Array.from({ length: size }, (_, i) => `a${i}`)
    const accounts = ids.map((id) => ({
      id,
      subject: id,
      email: null,
      authMethod: 'consumer',
      updatedAt: 1,
      createdAt: 1,
      needsReauth: false
    }))
    for (const id of ids) {
      const app = join(root, id, 'antigravity-cli')
      await fs.mkdir(app, { recursive: true, mode: 0o700 })
      await fs.writeFile(join(app, token), credential(id).replace('refresh-1', `refresh-${id}`), {
        mode: 0o600
      })
    }
    const store = profileAccounts()
    await store.edit(() => ({ accounts, selectedAccountId: 'a0' }))
    const opens = vi.spyOn(fs, 'open')
    const tokens = () => opens.mock.calls.filter(([file]) => String(file).endsWith(token)).length
    expect((await profileBackups(new Set(ids.slice(1)), 1))?.backups).toEqual([])
    expect(tokens()).toBe(1)
    opens.mockClear()
    expect(await profileBackups(new Set(), 1, () => false)).toBeUndefined()
    expect(tokens()).toBe(0)
    expect(await profileBackups(new Set(), 1, () => tokens() === 0)).toBeUndefined()
    expect(tokens()).toBe(1)
    opens.mockClear()
    const live = await profileBackups(new Set(), 1)
    expect(live?.backups.map((b) => b.account.id)).toEqual(ids.slice(1))
    expect(tokens()).toBe(size)
    opens.mockRestore()
    const selection = new AgyAccountSelection()
    selection.note({ accounts, selectedAccountId: 'a0' })
    const exits = ids.map((id) => selection.track(id))
    let notifications = 0
    selection.onOldLoginsGone(() => notifications++)
    const keys = vi.spyOn(Map.prototype, 'keys')
    for (const exit of exits) {
      exit()
    }
    const enumerations = keys.mock.calls.length
    keys.mockRestore()
    expect([enumerations, notifications]).toEqual([0, 1])
    for (const account of accounts) {
      await fs.writeFile(
        metadata(),
        JSON.stringify({ revision: account.id, accounts: [account], selectedAccountId: account.id })
      )
      if (!(await profileSignedOut(account.id, 2))) {
        throw new Error('rejection lost')
      }
    }
    await store.edit(() => ({ accounts: [], selectedAccountId: null }))
    expect((await store.read()).byId.size).toBe(0)
    expect(await read(metadata())).not.toContain('signedOutAt')
  },
  // The largest case performs 1,000 durable metadata replacements on disk.
  60000
)

it.skipIf(process.platform === 'win32')(
  'reclaims orphaned login files without following a linked profile',
  async () => {
    await add('a', 1)
    const root = paths.antigravityProfilesRoot(data)
    const retired = join(root, '.removed-44444444-4444-4444-8444-444444444444')
    const app = paths.antigravityProfileAppDataDir(retired)
    await fs.mkdir(app, { recursive: true, mode: 0o700 })
    await fs.writeFile(join(app, token), 'stale')
    await fs.mkdir(join(external, 'antigravity-cli'))
    const sentinel = join(external, 'antigravity-cli', token)
    await fs.writeFile(sentinel, 'outside')
    await fs.symlink(external, join(root, '.removed-55555555-5555-4555-8555-555555555555'))
    await repairAgyHostPointer()
    await expect(read(join(app, token))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await read(sentinel)).toBe('outside')
  }
)
