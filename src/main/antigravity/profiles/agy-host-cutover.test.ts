import { projectAntigravityUsageLimits } from '../../rate-limits/providers/antigravity/antigravity-usage-response'
import * as fs from 'node:fs/promises'
import { acpLaunchHome } from '../../acp/launch/acp-launch-home-before-first-turn'
import { acpLaunchSpecForAccount } from '../../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC as spec } from '../antigravity-acp-launch-spec'
import { AGY_NO_LOGIN_MARKER } from '../agy-stranded-login'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as roots from '../../orca-profiles/profile-storage-paths'
import * as recorder from '../../rate-limits/providers/antigravity/antigravity-profile-recorder'
import * as fixture from '../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import * as capabilities from './agy-isolation-capability'
import { pinAgyCommand } from './agy-terminal-routing'
import { pinnedProfile, resolveAgyProfileLaunch, selectedAgyProfile } from './agy-profile-launch'
import * as serviceApi from './agy-profile-service'
import { profileBackups, profileSignedOut } from './agy-profile-service'
import * as durable from '../../filesystem/durable-file-write'
import { antigravitySessionSlotDir } from '../antigravity-session-store'
import { ANTIGRAVITY_SESSION_STORE_HOOKS as hooks } from '../antigravity-session-store-hooks'
import { AgyAccountSelection, AGY_HOST_SELECTION } from '../agy-account-selection'
import * as host from '../native-account-host'
import * as drift from '../native-account-drift'
import * as launch from '../native-account-launch-restore'
import * as swap from '../native-account-selection-commit'
import * as linux from '../native-linux-credentials'
import * as mac from '../native-macos-credentials'
import { createAntigravityAccountUsageRecorder } from '../../rate-limits/providers/antigravity/antigravity-account-usage'
import * as usage from '../native-account-inactive-usage'
import { credential } from '../native-account-test-fixtures'
import { profileAccounts, type ProfileAccounts } from './antigravity-profile-accounts'
import * as paths from './antigravity-profile-paths'
const { createAgyHarness, RESET } = fixture
const { repairAgyHostPointer } = host
let data: string
let home: string
let external: string
const target = { runtime: 'host', wslDistro: null } as const
const temp = 'mcp_oauth_tokens.json.42.0123456789abcdef.tmp'
const token = 'antigravity-oauth-token'
const read = (path: string) => fs.readFile(path, 'utf8')
const missing = (e: NodeJS.ErrnoException) => e.code
const scrubbed = async (path: string) => expect(await read(path).catch(missing)).toBe('ENOENT')
const pointer = () => paths.antigravityHostPointerPath(data)
async function add(id: string, generation: number) {
  const flow = await profileAccounts().login()
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(data, id)
  await fs.writeFile(join(appDataDir, token), credential(id, generation), { mode: 0o600 })
  const email = `${id}@example.invalid`
  await flow.save({ id, profileDir, subject: id, email, needsReauth: false }, undefined)
  return profileDir
}
async function cutFor(
  h: Awaited<ReturnType<typeof createAgyHarness>>,
  id: string,
  sessionId = `chat-${id}`
) {
  const entry = await h.makeCut(sessionId, id, 'gemini-pro')
  const accountHome = { variable: 'GEMINI_HOME', path: external }
  const launchedAccount = { accountHome, accountId: id, fence: 1 }
  return { ...entry, home: accountHome, record: { ...entry.record, accountHome, launchedAccount } }
}
beforeEach(async () => {
  data = await fs.mkdtemp(join(tmpdir(), 'agy-cutover-'))
  home = join(data, 'home')
  external = join(home, '.gemini')
  const binDir = join(data, 'bin')
  await fs.mkdir(binDir, { recursive: true })
  await fs.writeFile(
    join(binDir, process.platform === 'win32' ? 'agy.exe' : 'agy'),
    '#!/bin/sh\n',
    {
      mode: 0o755
    }
  )
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('PATH', binDir)
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await fs.realpath(process.execPath),
    version: '1.5.30',
    supportsUnified: true
  })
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
  const service = await host.getAntigravityAccountService(target)
  await add('a', 1)
  const b = await add('b', 2)
  const store = profileAccounts()
  await store.edit((state) => ({
    accounts: [...state.accounts, { ...state.accounts[0], id: 'old', needsReauth: true }]
  }))
  const before = await fs.stat(pointer(), { bigint: true })
  await service.renameAccount('a', ' First ')
  await service.reorderAccounts(['a', 'old', 'b'])
  expect((await fs.stat(pointer(), { bigint: true })).ino).toBe(before.ino)
  const list = await service.listAccounts()
  expect(list.accounts.map((r) => r.displayName ?? r.id)).toEqual(['First', 'old', 'b'])
  await service.selectAccount('a')
  await service.selectAccount('b')
  expect(await read(pointer())).toBe(b)
  await service.selectAccount('a')
  await harness.runSwitch([await cutFor(harness, 'a')])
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
  await scrubbed(join(b, 'antigravity-cli', token))
  await service.removeAccount('old')
  expect(await read(join(external, 'config', 'hooks.json'))).toBe('{"user":true}')
  expect(await harness.tokenContents()).toBe(original)
  expect(await read(join(data, 'antigravity-accounts', 'vault')).catch(missing)).toBe('ENOENT')
  legacy.forEach((writer) => expect(writer).not.toHaveBeenCalled())
})
it('reads the native login only on System Default', async () => {
  const app = join(external, 'antigravity-cli')
  await fs.mkdir(app)
  await fs.writeFile(join(app, token), credential('external'), { mode: 0o600 })
  await profileAccounts().select(null)
  const service = await host.getAntigravityAccountService(target)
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
it('keeps an existing chat through account changes, removal and System default', async () => {
  await add('a', 1)
  await add('b', 2)
  const service = await host.getAntigravityAccountService(target)
  const slot = antigravitySessionSlotDir(data, 'chat')
  const db = join(slot, 'conversations', 'old.db')
  await fs.mkdir(join(slot, 'conversations'), { recursive: true })
  await fs.writeFile(db, 'before')
  const app = join(external, 'antigravity-cli')
  await fs.mkdir(app, { recursive: true })
  await fs.writeFile(join(app, token), credential('outside'), { mode: 0o600 })
  const accountHome = { variable: 'GEMINI_HOME', path: external }
  const input = {
    env: { HOME: home, USERPROFILE: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' },
    dataDirectory: data,
    accountHome,
    sessionId: 'chat',
    resumeNativeId: 'old',
    assertCurrent: () => {}
  }
  const start = async (id: string | null) => {
    await profileAccounts().select(id)
    const launch = await acpLaunchHome(spec, accountHome, input)
    const bound = acpLaunchSpecForAccount(spec, launch)
    await bound.prepareSessionStore!(input)
    expect(await read(join(slot, token))).toBe(
      credential(id ?? 'outside', id === 'a' ? 1 : id === 'b' ? 2 : undefined)
    )
  }
  for (const id of ['a', 'b', 'a']) {
    await start(id)
    await fs.appendFile(db, id)
  }
  await service.removeAccount('a')
  expect(await read(join(slot, token))).toBe(credential('a', 1))
  await start(null)
  expect(await read(db)).toBe('beforeaba')
  expect(await read(join(app, token))).toBe(credential('outside'))
  await fs.unlink(join(app, token))
  await start('b')
  await scrubbed(join(app, token))
})
it('refuses missing saved history and allows a first unsaved turn', async () => {
  const path = await add('a', 1)
  const input = {
    env: { HOME: home, USERPROFILE: home },
    dataDirectory: data,
    accountHome: { variable: 'GEMINI_HOME', path },
    sessionId: 'chat',
    resumeNativeId: 'old',
    assertCurrent: () => {}
  }
  const start = (unsaved: boolean) =>
    hooks.prepareSessionStore!({ ...input, mayBeUnsaved: async () => unsaved })
  await expect(start(false)).rejects.toThrow('Missing Antigravity conversation database')
  await start(true)
})
it('clears the marker before publishing a saved login on macOS', async () => {
  const path = await add('a', 1)
  const slot = antigravitySessionSlotDir(data, 'chat')
  await fs.mkdir(slot, { recursive: true })
  await fs.writeFile(join(slot, AGY_NO_LOGIN_MARKER), '')
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    await hooks.prepareSessionStore!({
      env: { HOME: home, USERPROFILE: home },
      dataDirectory: data,
      accountHome: { variable: 'GEMINI_HOME', path },
      sessionId: 'chat',
      assertCurrent: () => {}
    })
    await scrubbed(join(slot, AGY_NO_LOGIN_MARKER))
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
})
it('keeps the original account on failed retirement publication and fences late registrations', async () => {
  const dir = await add('a', 1)
  const service = await host.getAntigravityAccountService(target)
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
    const [b, a] = [await add('b', 2), await add('a', 1)]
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
      host.setAntigravityAccountSwitchingEnabled(() => true)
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
it.each([true, false])(
  'moves the same chat from A to B to C on successive limits (existing %s)',
  async (existing) => {
    const h = await createAgyHarness(home)
    const sessionId = 'same-chat'
    const slot = antigravitySessionSlotDir(data, sessionId)
    const db = join(slot, 'conversations', `${sessionId}.db`)
    if (existing) {
      await fs.mkdir(join(slot, 'conversations'), { recursive: true })
      await fs.writeFile(db, 'before')
    }
    await add('a', 1)
    await add('b', 2)
    await add('c', 3)
    await profileAccounts().select('a')
    const accountHome = { variable: 'GEMINI_HOME', path: external }
    const input = {
      accountHome,
      dataDirectory: data,
      sessionId,
      env: { HOME: home, USERPROFILE: home },
      assertCurrent: () => {}
    }
    for (const [index, id] of ['a', 'b', 'c'].entries()) {
      const resolved = await acpLaunchHome(spec, accountHome, input)
      const bound = acpLaunchSpecForAccount(spec, resolved)
      await bound.prepareSessionStore!({
        ...input,
        resumeNativeId: existing || index ? sessionId : undefined
      })
      expect(await read(join(slot, token))).toBe(credential(id, index + 1))
      await fs.appendFile(db, id)
      if (id !== 'c') {
        const entry = await cutFor(h, id, sessionId)
        await h.runSwitch([{ ...entry, cut: { ...entry.cut, turnItemId: `turn-${id}` } }])
      }
    }
    expect(await read(db)).toBe(existing ? 'beforeabc' : 'abc')
  }
)
it('records late evidence against the original profile and restores failed automatic switches', async () => {
  const h = await createAgyHarness(home)
  await add('a', 1)
  const b = await add('b', 2)
  await h.runSwitch([await cutFor(h, 'a')])
  expect(h.settings().accountCooldowns?.antigravity).toHaveProperty(['v1:m:a:a.gemini'])
  await h.runSwitch([await cutFor(h, 'b')])
  expect(await read(pointer())).toBe(b)
  await add('c', 3)
  await profileAccounts().select('b')
  const retry = await cutFor(h, 'b')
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
    const row = { email: null, authMethod: 'consumer', needsReauth: false }
    const accounts = ids.map((id) => ({ ...row, id, subject: id, updatedAt: 1, createdAt: 1 }))
    for (const id of ids) {
      const app = join(root, id, 'antigravity-cli')
      await fs.mkdir(app, { recursive: true, mode: 0o700 })
      const login = credential(id).replace('refresh-1', `refresh-${id}`)
      await fs.writeFile(join(app, token), login, { mode: 0o600 })
    }
    const store = profileAccounts()
    await store.edit(() => ({ accounts, selectedAccountId: 'a0' }))
    await repairAgyHostPointer()
    await selectedAgyProfile(data)
    const listings = vi.spyOn(fs, 'readdir')
    const writes = vi.spyOn(durable, 'writeFileDurable')
    const visit = vi.fn(() => undefined)
    Object.defineProperty((await store.read()).accounts[1], 'retiring', { get: visit })
    for (let i = 0; i < 3; i++) {
      await repairAgyHostPointer()
      await selectedAgyProfile(data)
    }
    expect([visit.mock.calls.length, writes.mock.calls.length]).toEqual([0, 0])
    await profileSignedOut('a0', 5)
    await selectedAgyProfile(data)
    expect(listings).not.toHaveBeenCalled()
    listings.mockRestore()
    writes.mockClear()
    for (const at of [5, 4, 4]) {
      expect(await profileSignedOut('a0', at)).toBe(true)
    }
    expect(writes).not.toHaveBeenCalled()
    expect((await store.signedOut())[0][2]).toBe(5)
    writes.mockRestore()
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
    for (const id of [ids[0], ids.at(-1)!]) {
      await store.select(id)
      const path = join(root, id, 'antigravity-cli', token)
      for (const bad of [credential('other'), '{}', null]) {
        await (bad ? fs.writeFile(path, bad) : fs.unlink(path))
        opens.mockClear()
        expect(await profileBackups(new Set(), 1)).toBeUndefined()
        expect(tokens()).toBe(bad ? 1 : 0)
      }
    }
    opens.mockRestore()
    const selection = new AgyAccountSelection()
    selection.note({ accounts, selectedAccountId: 'a0' })
    const exits = ids.map((id) => selection.track(id))
    let notifications = 0
    selection.onOldLoginsGone(() => notifications++)
    const keys = vi.spyOn(Map.prototype, 'keys')
    exits.forEach((exit) => exit())
    const enumerations = keys.mock.calls.length
    keys.mockRestore()
    expect([enumerations, notifications]).toEqual([0, 1])
    for (const account of accounts) {
      const state = { revision: account.id, accounts: [account], selectedAccountId: account.id }
      await fs.writeFile(metadata(), JSON.stringify(state))
      expect(await profileSignedOut(account.id, 2)).toBe(true)
    }
    const rows: ProfileAccounts['accounts'] = []
    for (const a of accounts) {
      const retiring = await paths.profileDirectoryIdentity(join(root, a.id))
      rows.push({ ...a, needsReauth: true, retiring })
    }
    await store.edit(() => ({ accounts: rows, selectedAccountId: null }))
    const release = AGY_HOST_SELECTION.track('a0')
    const commits = vi.spyOn(durable, 'writeFileDurable')
    try {
      await repairAgyHostPointer()
      expect((await store.read()).accounts.map((a) => a.id)).toEqual(['a0'])
      expect(commits.mock.calls.filter((c) => c[1] === metadata())).toHaveLength(1)
    } finally {
      release()
    }
    await repairAgyHostPointer()
    expect((await fs.readdir(root)).filter(paths.isValidAntigravityAccountId)).toEqual([])
    const service = await host.getAntigravityAccountService(target)
    commits.mockRestore()
    for (const id of ids) {
      const dir = await add(id, 1)
      const accountHome = { variable: 'GEMINI_HOME', path: dir }
      const env = { HOME: home, USERPROFILE: home }
      const input = { accountHome, env, sessionId: id, dataDirectory: data }
      await hooks.prepareSessionStore!({ ...input, assertCurrent: vi.fn() })
      await service.removeAccount(id)
    }
    expect((await fs.readdir(root)).filter(paths.isValidAntigravityAccountId)).toEqual([])
    expect((await store.read()).byId.size).toBe(0)
    expect(await store.signedOut()).toEqual([])
  },
  120000
)
it.skipIf(process.platform === 'win32')(
  'reclaims orphaned login files without following a linked profile',
  async () => {
    await add('a', 1)
    const root = paths.antigravityProfilesRoot(data)
    const retired = join(root, '.removed-44444444-4444-4444-8444-444444444444')
    const app = paths.antigravityProfileAppDataDir(retired)
    await fs.mkdir(app, { recursive: true, mode: 0o700 })
    await fs.writeFile(join(app, temp), 'stale')
    await fs.writeFile(join(app, `${temp}x`), 'keep')
    await fs.mkdir(join(external, 'antigravity-cli'))
    const sentinel = join(external, 'antigravity-cli', token)
    await fs.writeFile(sentinel, 'outside')
    await fs.symlink(external, join(root, '.removed-55555555-5555-4555-8555-555555555555'))
    await repairAgyHostPointer()
    await scrubbed(join(app, temp))
    expect(await read(join(app, `${temp}x`))).toBe('keep')
    expect(await read(sentinel)).toBe('outside')
  }
)
it.each([null, 'b', 'timeout'])(
  'records a late cut with unavailable selection %s',
  async (mode) => {
    const selectedAccountId = mode === 'timeout' ? 'b' : mode
    let now = RESET - 60000
    const h = await createAgyHarness(home, { now: () => now })
    await add('a', 1)
    await add('b', 2)
    await profileAccounts().edit(({ accounts }) => ({
      accounts: accounts.map((r) => ({ ...r, needsReauth: r.id === 'b' })),
      selectedAccountId
    }))
    if (mode === 'timeout') {
      vi.spyOn(serviceApi, 'profileBackups').mockImplementation(() => {
        now = RESET
        return new Promise(() => {})
      })
    }
    await h.runSwitch([await cutFor(h, 'a')])
    expect(h.settings().accountCooldowns?.antigravity).toHaveProperty(['v1:m:a:a.gemini'])
    expect((await profileAccounts().read()).selectedAccountId).toBe(selectedAccountId)
  }
)
it('vetoes fresh exhaustion during switch preparation', async () => {
  const reading = vi.spyOn(recorder, 'profileReading')
  const window = { usedPercent: 100, resetsAt: RESET, windowMinutes: 1, resetDescription: null }
  const bucket = { ...window, id: 'gemini-weekly', name: 'weekly' }
  const usage = {
    description: null,
    session: null,
    weekly: null,
    buckets: [bucket],
    emptyQuotaNote: null
  }
  const spent = projectAntigravityUsageLimits(usage, RESET - 60000)
  const h = await createAgyHarness(home, { onFlushState: () => reading.mockReturnValue(spent) })
  await add('b', 2)
  const a = await add('a', 1)
  await h.runSwitch([await cutFor(h, 'a')])
  expect(await read(pointer())).toBe(a)
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
})
it.skipIf(process.platform === 'win32')(
  'retains ambiguous plugin links and detects a second slot created during pruning',
  async () => {
    const dir = await add('a', 1)
    const slot = antigravitySessionSlotDir(dir, 'first')
    const app = join(dir, 'antigravity-cli')
    const link = join(slot, 'plugin_bin')
    await fs.mkdir(slot, { recursive: true, mode: 0o700 })
    await fs.mkdir(join(external, 'child'))
    await fs.symlink(join(external, 'child'), join(app, 'hop'))
    const raw = `${app}/hop/../plugin_bin`
    await fs.symlink(raw, link)
    const cache = join(antigravitySessionSlotDir(dir, 'second'), 'cache')
    const file = join(cache, 'acp-auth-state.json')
    const prune = fs.rmdir
    const inject = vi.spyOn(fs, 'rmdir').mockImplementation(async (...args) => {
      if ((await fs.realpath(args[0])) === (await fs.realpath(slot))) {
        await fs.mkdir(cache, { recursive: true, mode: 0o700 })
        await fs.writeFile(file, 'late')
      }
      return prune(...args)
    })
    await expect(serviceApi.removeProfile('a')).rejects.toThrow()
    inject.mockRestore()
    expect((await profileAccounts().read()).byId.get('a')?.retiring).toBeTruthy()
    await repairAgyHostPointer()
    await scrubbed(file)
    expect(await fs.readlink(link)).toBe(raw)
    expect((await profileAccounts().read()).byId.size).toBe(0)
  }
)
it.each(['cache', '.orca-credential-switch/archive'])(
  'rechecks %s after pruning',
  async (child) => {
    const app = join(await add('a', 1), 'antigravity-cli')
    const folder = join(app, child)
    const file = join(folder, child === 'cache' ? 'acp-auth-state.json' : `${token}.1`)
    await fs.mkdir(folder, { recursive: true, mode: 0o700 })
    await fs.writeFile(join(folder, 'keep'), 'keep')
    await fs.mkdir(join(app, 'plugin_bin'))
    const prune = fs.rmdir
    const inject = vi.spyOn(fs, 'rmdir').mockImplementation(async (...args) => {
      if (String(args[0]).endsWith('plugin_bin')) {
        await fs.writeFile(file, 'late')
      }
      return prune(...args)
    })
    await expect(serviceApi.removeProfile('a')).rejects.toThrow()
    inject.mockRestore()
    expect((await profileAccounts().read()).byId.get('a')?.retiring).toBeTruthy()
    await repairAgyHostPointer()
    await scrubbed(file)
    expect((await profileAccounts().read()).byId.size).toBe(0)
  }
)

it('verifies the configured host agy command during automatic switching in both directions', async () => {
  const [a, b] = [await add('a', 1), await add('b', 2)]
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy'
  const customDir = join(data, 'custom')
  const pathDir = join(data, 'path-bin')
  const emptyDir = join(data, 'empty-path')
  await Promise.all([
    fs.mkdir(customDir, { recursive: true }),
    fs.mkdir(pathDir, { recursive: true }),
    fs.mkdir(emptyDir, { recursive: true })
  ])
  const goodCustom = join(customDir, `good-${binName}`)
  const oldCustom = join(customDir, `old-${binName}`)
  const goodOnPath = join(pathDir, binName)
  await Promise.all([
    fs.writeFile(goodCustom, '#!/bin/sh\n', { mode: 0o755 }),
    fs.writeFile(oldCustom, '#!/bin/sh\n', { mode: 0o755 }),
    fs.writeFile(goodOnPath, '#!/bin/sh\n', { mode: 0o755 })
  ])
  const probe = vi
    .spyOn(capabilities, 'probeAgyIsolationCapability')
    .mockImplementation(async ({ command }) =>
      command === oldCustom
        ? { status: 'unsupported-version', version: '1.5.14' }
        : { status: 'supported', binaryPath: command, version: '1.5.30', supportsUnified: true }
    )

  // Direction 1: configured 1.5.30 with NO agy on PATH must succeed.
  vi.stubEnv('PATH', emptyDir)
  const h1 = await createAgyHarness(home)
  h1.settings().agentCmdOverrides = { antigravity: goodCustom }
  await profileAccounts().select('a')
  probe.mockClear()
  await h1.runSwitch([await cutFor(h1, 'a')])
  expect(probe).toHaveBeenCalledWith(expect.objectContaining({ command: goodCustom }))
  expect(await read(pointer())).toBe(b)

  // Direction 2: configured 1.5.14 with 1.5.30 on PATH must reject without mutating selection.
  vi.stubEnv('PATH', pathDir)
  const h2 = await createAgyHarness(home)
  h2.settings().agentCmdOverrides = { antigravity: oldCustom }
  await profileAccounts().select('a')
  probe.mockClear()
  await expect(h2.runSwitch([await cutFor(h2, 'a')])).rejects.toThrow(
    'Update agy to 1.5.16+ to switch accounts (found 1.5.14).'
  )
  expect(probe).toHaveBeenCalledWith(expect.objectContaining({ command: oldCustom }))
  expect((await profileAccounts().read()).selectedAccountId).toBe('a')
  expect(await read(pointer())).toBe(a)
})

it('rolls back automatic switching if agentCmdOverrides.antigravity changes during guard preparation', async () => {
  const [a] = [await add('a', 1), await add('b', 2)]
  await profileAccounts().select('a')
  const missingBin = join(data, 'missing', process.platform === 'win32' ? 'agy.exe' : 'agy')
  let mutated = false
  const h = await createAgyHarness(home, {
    onFlushState: () => {
      if (!mutated) {
        mutated = true
        h.settings().agentCmdOverrides = { antigravity: missingBin }
      }
    }
  })

  await h.runSwitch([await cutFor(h, 'a')])
  expect(mutated).toBe(true)
  expect(h.settings().agentCmdOverrides?.antigravity).toBe(missingBin)
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
  expect((await profileAccounts().read()).selectedAccountId).toBe('a')
  expect(await read(pointer())).toBe(a)
})

it.each(['antigravity-agy-chat', 'antigravity-chat'])(
  'uses the selected Google login in %s',
  async (folder) => {
    const path = await add('a', 1)
    await profileAccounts().select('a')
    const accountHome = { variable: 'GEMINI_HOME', path: join(data, folder) }
    const auth = (
      method: 'oauth-business' | 'oauth-personal' | 'gemini-api-key' | 'agent-platform'
    ) => ({ method, gcpProject: 'p', gcpLocation: 'global' })
    const launch = (method: Parameters<typeof auth>[0]) =>
      acpLaunchHome(spec, accountHome, {
        dataDirectory: data,
        resolveCommandSettings: () => ({ antigravityChatAuth: auth(method) })
      })
    for (const method of ['oauth-business', 'oauth-personal'] as const) {
      const selected = await launch(method)
      expect(selected).toEqual({ variable: 'GEMINI_HOME', path })
      const bound = acpLaunchSpecForAccount(spec, selected)
      await bound.prepareSessionStore!({
        env: { HOME: home, USERPROFILE: home },
        dataDirectory: data,
        accountHome,
        antigravityChatAuth: auth(method),
        sessionId: 'chat',
        assertCurrent: () => {}
      })
      if (method === 'oauth-business') {
        expect(
          JSON.parse(await read(join(antigravitySessionSlotDir(data, 'chat'), 'settings.json')))
        ).toEqual({ auth: { type: method }, gcp: { project: 'p', location: 'global' } })
      }
      expect(await read(join(antigravitySessionSlotDir(data, 'chat'), token))).toBe(
        credential('a', 1)
      )
    }
    expect(await launch('gemini-api-key')).toEqual(accountHome)
    expect(await launch('agent-platform')).toEqual(accountHome)
    await profileAccounts().select(null)
    expect(await launch('oauth-personal')).toEqual(accountHome)
    expect(await launch('oauth-business')).toEqual(accountHome)
  }
)

it('finishes a pending release move once and keeps the original', async () => {
  const path = await add('a', 1)
  const app = join(external, 'antigravity-cli')
  const slot = antigravitySessionSlotDir(data, 'chat')
  const db = join('conversations', 'old.db')
  await fs.mkdir(join(app, 'conversations'), { recursive: true })
  await fs.writeFile(join(app, db), 'before')
  const { stageAntigravitySessionMigration } = await import('../antigravity-session-migration')
  await stageAntigravitySessionMigration(app, slot, 'old', true, process.platform)
  const start = () =>
    hooks.prepareSessionStore!({
      env: { HOME: home, USERPROFILE: home },
      dataDirectory: data,
      accountHome: { variable: 'GEMINI_HOME', path },
      sessionId: 'chat',
      resumeNativeId: 'old',
      assertCurrent: () => {}
    })
  await fs.rename(join(app, db), join(app, 'saved'))
  await expect(start()).rejects.toThrow()
  await fs.rename(join(app, 'saved'), join(app, db))
  await start()
  await fs.appendFile(join(slot, db), 'after')
  await start()
  await start()
  expect(await read(join(slot, db))).toBe('beforeafter')
  expect(await read(join(app, db))).toBe('before')
  await scrubbed(join(slot, `${db}.migrating`))
})

it('switches on the home configured for the agent', async () => {
  await add('a', 1)
  const b = await add('b', 2)
  await profileAccounts().select('a')
  const h = await createAgyHarness(join(data, 'other'))
  await h.runSwitch([await h.makeCut('chat-a', 'a', 'gemini-pro')])
  expect(await read(pointer())).toBe(b)
})

it.skipIf(process.platform === 'win32')(
  'shares only terminal history across saved launches and plain agy',
  async () => {
    const app = join(external, 'antigravity-cli')
    const launch = (id: string) =>
      resolveAgyProfileLaunch(data, `id:${id}`, [], {
        HOME: home,
        PATH: process.env.PATH,
        ORCA_AGY_LAUNCHER: process.execPath
      })
    const a = join(await add('a', 1), 'antigravity-cli')
    const b = join(await add('b', 2), 'antigravity-cli')
    await launch('a')
    const db = 'conversations/old.db'
    await fs.writeFile(join(a, db), 'first')
    await fs.mkdir(join(a, 'brain', 'old'))
    await launch('b')
    await fs.appendFile(join(b, db), 'second')
    expect(await read(join(app, db))).toBe('firstsecond')
    expect(await fs.realpath(join(b, 'brain', 'old'))).toBe(join(app, 'brain', 'old'))
    await scrubbed(join(app, token))
    expect(await read(join(a, token))).toBe(credential('a', 1))
    expect(await read(join(b, token))).toBe(credential('b', 2))
  }
)
