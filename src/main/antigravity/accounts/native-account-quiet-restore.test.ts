import type { TelemetrySettings } from '#shared/telemetry/telemetry-settings-types'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi, onTestFinished } from 'vitest'
import {
  antigravityProfileAppDataDir,
  antigravityProfileDir,
  reserveAntigravityProfile
} from '../profiles/antigravity-profile-paths'
import {
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE
} from '../credentials/native-credential-slot'
import { AntigravityKeychainAccessError } from '../credentials/native-macos-credentials'
import { AntigravityAccountService } from './native-account-service'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'

const chatHost = vi.hoisted(() => vi.fn())
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: chatHost
}))

// Two saved accounts, `b` selected, and agy's keychain item rewritten since Orca last read it: a
// read of the login that names it could raise a keychain dialog.
async function drifted() {
  const h = harness(credential('a'))
  await h.service.addCurrentAccount()
  h.setNative(credential('b'))
  const { accounts } = await h.service.addCurrentAccount()
  await h.service.selectAccount(accounts.find((account) => account.subject === 'b')!.id)
  h.setNative(credential('a'))
  const backend = {
    ...h.backend,
    readWithoutPrompt: vi.fn(async () => ({
      fingerprint: 'rewritten',
      stableFrom: 0,
      settled: true
    }))
  }
  vi.mocked(h.backend.read).mockClear()
  const service = new AntigravityAccountService(h.store, backend, Date.now, {
    signInHoldsLogin: () => false,
    mayHaveDrifted: () => true
  })
  return { h, service }
}

it('never reads a login only a keychain dialog could name when nobody asked for the restore', async () => {
  const { h, service } = await drifted()
  await service.prepareForLaunch({ mayPrompt: false, quiet: true })
  expect(h.backend.read).not.toHaveBeenCalled()
  expect(h.getNative()).toBe(credential('a'))
})

const privateTest = it.skipIf(process.platform === 'win32')

const changedEntry = () => ({ fingerprint: 'changed', stableFrom: 0, settled: true })

async function privateAccounts(initial = credential('a')) {
  const dir = await mkdtemp(join(tmpdir(), 'agy-private-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const h = harness(initial)
  const a = (await h.service.addCurrentAccount({ keepUnidentified: true })).activeAccountId!
  h.setNative(credential('b', 2))
  const b = (await h.service.addCurrentAccount()).activeAccountId!
  const reopen = (readForImport = h.backend.read) =>
    new AntigravityAccountService(
      h.store,
      { ...h.backend, readForImport, read: readForImport },
      Date.now,
      undefined,
      () => true,
      dir
    )
  const app = (id: string) => antigravityProfileAppDataDir(antigravityProfileDir(dir, id))
  const file = (id: string) => join(app(id), ANTIGRAVITY_LEGACY_TOKEN_FILE)
  const row = () => h.getVault().accounts.find((row) => row.id === a)!
  return { h, a, b, reopen, file, app, row, dir }
}

privateTest(
  'recovers a later private repair by row without changing the choice or restoring removed rows',
  async () => {
    const { h, a, b, reopen } = await privateAccounts()
    const repaired = refreshedWithoutIdToken(5, 'rotated', 'A@example.invalid')
    h.setNative(repaired)
    const service = reopen()
    await service.prepareProfile(a)
    await h.store.write({ ...h.getVault(), selectedAccountId: b, pendingManualSelection: a })
    await service.selectAccount(b)
    expect(h.getVault().pendingManualSelection).toBeUndefined()
    expect(h.getNative()).toBe(repaired)
    h.setNative(credential('a'))
    await h.service.readCurrentAccount()
    const saved = () => h.getVault().accounts.find((row) => row.id === a)?.credentials
    expect(saved()).toBe(credential('a'))
    const again = reopen()
    await again.prepareProfile(a)
    expect(saved()).toBe(repaired)
    expect((await again.readSelection()).selectedAccountId).toBe(b)
    await again.selectAccount(null)
    await again.removeAccount(a)
    await expect(reopen().prepareProfile(a)).rejects.toThrow('not found')
    expect(await h.service.readSelection()).toEqual({ selectedAccountId: null, accountIds: [b] })
  }
)

privateTest.each(['named', 'unnamed'])(
  'keeps %s accounts signed in when renewal drops both identity fields',
  async (kind) => {
    const initial =
      kind === 'named' ? credential('a') : refreshedWithoutIdToken(1, 'refresh-1', null)
    const { a, reopen, file, row } = await privateAccounts(initial)
    const service = reopen()
    await service.prepareProfile(a)
    const renewed = refreshedWithoutIdToken(8, 'refresh-1', null)
    await writeFile(file(a), renewed)
    await service.prepareProfile(a)
    expect(row().credentials).toBe(renewed)
    expect(row().signedOutAt).toBeUndefined()
  }
)

privateTest(
  'keeps both logins and requests sign-in when the folder owner is different or unknown',
  async () => {
    const { a, reopen, row, file } = await privateAccounts()
    const service = reopen()
    await service.prepareProfile(a)
    for (const other of [
      refreshedWithoutIdToken(8, 'refresh-1', 'other@example.invalid'),
      refreshedWithoutIdToken(9, 'rotated', null),
      credential('other', 10),
      refreshedWithoutIdToken(11).replace('consumer', 'gcp')
    ]) {
      await writeFile(file(a), other)
      await expect(service.prepareProfile(a, 'chat')).rejects.toThrow(/Sign in again/i)
      expect(row().profileOwnerMismatch).toBe(true)
      expect(row().signedOutAt).toBeUndefined()
      expect(row().credentials).toBe(credential('a'))
      expect(await readFile(file(a), 'utf8')).toBe(other)
    }
  }
)

privateTest('a vault edit queued during first use sees the committed folder renewal', async () => {
  const { a, h, reopen, row } = await privateAccounts()
  const renewed = refreshedWithoutIdToken(7)
  h.setNative(renewed)
  let edit: Promise<string> | undefined
  const service = reopen(async () => {
    edit = service.renameAccount(a, 'Work').then(() => row().credentials)
    return h.backend.read()
  })
  await service.prepareProfile(a)
  expect(await edit).toBe(renewed)
  expect(row().displayName).toBe('Work')
})

privateTest('a computer login is current without a selection and Save persists a row', async () => {
  const { dir } = await privateAccounts()
  const h = harness()
  const service = new AntigravityAccountService(
    h.store,
    { ...h.backend, readForImport: h.backend.read },
    () => 1000,
    undefined,
    () => true,
    dir
  )
  expect((await service.listAccounts()).currentAccount?.email).toBe('a@example.invalid')
  expect((await service.addCurrentAccount()).accounts).toHaveLength(1)
  expect(h.getVault().accounts[0].credentials).toBe(credential('a'))
  expect(h.getVault().selectedAccountId).toBeNull()
  h.setNative(null)
  await expect(service.addCurrentAccount()).rejects.toThrow()
})

privateTest.each(['other', 'show', 'save'])('keeps a newer login for A after %s', async (first) => {
  const { a, b, h, reopen, file, row } = await privateAccounts()
  h.backend.readWithoutPrompt = async () => ({ fingerprint: 'new', stableFrom: 0, settled: true })
  const fresh = refreshedWithoutIdToken(40, 'new-grant')
  h.setNative(fresh)
  const service = reopen()
  await service.prepareProfile(a, 'chat')
  if (first === 'other') {
    await service.prepareProfile(b)
  } else if (first === 'show') {
    await service.readCurrentAccount()
  } else {
    await service.addCurrentAccount()
  }
  expect(row().credentials).toBe(fresh)
  await reopen().prepareProfile(a)
  expect(await readFile(file(a), 'utf8')).toBe(fresh)
  expect(h.getVault().accounts.find((account) => account.id === b)?.credentials).toBe(
    credential('b', 2)
  )
})

privateTest('keeps the computer login name across an in-place Keychain renewal', async () => {
  const { h, reopen } = await privateAccounts()
  let fingerprint = 'first'
  h.backend.readWithoutPrompt = async () => ({
    fingerprint,
    createdAt: '20300101000000Z',
    stableFrom: 0,
    settled: true
  })
  await reopen().readCurrentAccount()
  fingerprint = 'renewed'
  h.setNative(refreshedWithoutIdToken(9, 'refresh-2', 'b@example.invalid'))
  expect((await reopen().listAccounts()).currentAccount?.email).toBe('b@example.invalid')
})

privateTest('matches a saved computer login without selecting it', async () => {
  const { b, reopen } = await privateAccounts()
  expect(await reopen().listAccounts()).toMatchObject({
    selectedAccountId: null,
    activeAccountId: b,
    currentAccount: { email: 'b@example.invalid' }
  })
})

privateTest(
  'reports a locked computer login only when it supplies the current account',
  async () => {
    const { a, reopen } = await privateAccounts()
    const locked = new Error('keyring locked')
    const service = reopen(async () => {
      throw locked
    })
    await expect(service.listAccounts()).rejects.toBe(locked)
    await service.selectAccount(a)
    expect((await service.withSystemDefault(await service.listAccounts())).activeAccountId).toBe(a)
  }
)

privateTest('unattended starts defer a changed Keychain login until a single click', async () => {
  const { a, h, reopen, file, dir } = await privateAccounts()
  vi.stubEnv('HOME', dir)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  h.setNative(credential('a', 8))
  h.backend.readWithoutPrompt = async () => changedEntry()
  let questions = 0
  const read = async () => {
    questions++
    return h.backend.read()
  }
  const service = reopen(read)
  await service.prepareProfile(a, 'chat')
  await service.prepareProfile(a, 'terminal')
  expect(questions).toBe(0)
  expect(await readFile(file(a), 'utf8')).toBe(credential('a'))
  await reopen(read).prepareProfile(a)
  expect(await readFile(file(a), 'utf8')).toBe(credential('a', 8))
  await reopen(read).prepareProfile(a)
  expect(questions).toBe(1)
  h.backend.readWithoutPrompt = async () => ({
    fingerprint: 'refused',
    stableFrom: 0,
    settled: true
  })
  const denied = reopen(async () => {
    throw new AntigravityKeychainAccessError('antigravityKeychainDenied')
  })
  await denied.prepareProfile(a)
  await denied.prepareProfile(a, 'chat')
  await denied.prepareProfile(a)
  expect(await readFile(file(a), 'utf8')).toBe(credential('a', 8))
})

privateTest.each(['select', 'show', 'save'])(
  'an open %s question never holds the launch queue',
  async (action) => {
    const { a, b, h, reopen, file } = await privateAccounts()
    h.backend.readWithoutPrompt = async () => changedEntry()
    const service = reopen(async () => {
      await service.prepareProfile(b, 'chat')
      await service.selectAccount(b)
      return h.backend.read()
    })
    if (action === 'select') {
      await service.prepareProfile(a)
    } else if (action === 'show') {
      await service.readCurrentAccount()
    } else {
      await service.addCurrentAccount()
    }
    expect(await readFile(file(b), 'utf8')).toBe(credential('b', 2))
    expect(h.getVault().selectedAccountId).toBe(b)
  }
)

privateTest(
  'a signed-out choice can retry a refused import without crediting a late answer',
  async () => {
    const { a, h, reopen, row, file } = await privateAccounts()
    let fingerprint = 'changed'
    h.backend.readWithoutPrompt = async () => ({ fingerprint, stableFrom: 0, settled: true })
    h.setNative(credential('a', 8))
    let attempts = 0
    const service = reopen(async () => {
      if (++attempts === 1) {
        throw new AntigravityKeychainAccessError('antigravityKeychainDenied')
      }
      if (attempts === 2) {
        fingerprint = 'superseded'
      }
      return h.backend.read()
    })
    await service.prepareProfile(a)
    expect(h.getVault().verifiedLogin).toBeUndefined()
    const vault = h.getVault()
    vault.accounts.find((item) => item.id === a)!.signedOutAt = row().updatedAt
    await h.store.write(vault)
    await service.prepareProfile(a)
    expect(attempts).toBe(2)
    expect(row().credentials).toBe(credential('a'))
    await service.prepareProfile(a)
    expect(await readFile(file(a), 'utf8')).toBe(credential('a', 8))
  }
)

privateTest('only an explicit reselect restores a saved login replaced in a terminal', async () => {
  const { a, reopen, file, row } = await privateAccounts()
  const service = reopen()
  await service.selectAccount(a)
  await service.prepareProfile(a, 'chat')
  const other = credential('other', 7)
  await writeFile(file(a), other)
  await expect(service.prepareProfile(a, 'chat')).rejects.toThrow(/Sign in again/i)
  expect(await readFile(file(a), 'utf8')).toBe(other)
  expect(row().credentials).toBe(credential('a'))
  expect((await service.listAccounts()).signedOutAccountIds).toContain(a)
  await service.prepareProfile(a)
  await service.selectAccount(a)
  await service.prepareProfile(a, 'chat')
  expect((await service.listAccounts()).signedOutAccountIds).not.toContain(a)
  expect(await readFile(file(a), 'utf8')).toBe(credential('a'))
})

privateTest('an interrupted shared switch does not hide private backups', async () => {
  const { a, b, h, reopen } = await privateAccounts()
  await h.store.write({ ...h.getVault(), selectedAccountId: a, pendingAutomaticSelection: b })
  const selection = await import('./agy-account-selection')
  using _enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
  const { readAgySwitchBackups } = await import('./agy-quota-group')
  const candidates = await reopen().runPromptFreeUsageOp(async ({ store, parseCredential }) =>
    readAgySwitchBackups(await store.read(), parseCredential, new Set(), 0)
  )
  expect(candidates?.backups.map(({ account }) => account.id)).toEqual([b])
})

privateTest('leaves first use pending until the computer login is readable', async () => {
  const { a, h, reopen, row, file } = await privateAccounts()
  const repaired = refreshedWithoutIdToken(7)
  h.setNative(repaired)
  const locked = new Error('keychain locked')
  vi.mocked(h.backend.read).mockRejectedValueOnce(locked)
  const service = reopen()
  await expect(service.prepareProfile(a)).rejects.toBe(locked)
  await expect(readFile(file(a))).rejects.toMatchObject({ code: 'ENOENT' })
  await service.prepareProfile(a)
  expect(row().credentials).toBe(repaired)
})

privateTest('removes only the stopped chat copies of a removed login', async () => {
  const { a, b, dir, reopen } = await privateAccounts()
  const service = reopen()
  const { antigravitySessionSlotDir } = await import('../sessions/antigravity-session-store')
  const { copyAgyLoginIntoAppDataDir } = await import('../login/agy-login-copy')
  const records = ['stopped', 'running', 'other', 'held', 'computer'].map((sessionId) => ({
    sessionId,
    provider: 'antigravity',
    launchedAccount: { accountId: `auth:oauth-business:${a}` },
    lease: { claimStatus: sessionId === 'held' ? 'live' : 'released', handoffStage: null }
  }))
  const host = {
    deps: {
      store: {
        listRecords: () => records,
        getRecord: (id: string) => records.find((r) => r.sessionId === id)
      }
    },
    reads: { agentRunning: (id: string) => id === 'running' },
    serialize: (_id: string, run: () => Promise<void>) => run()
  }
  chatHost.mockReturnValue(host)
  onTestFinished(() => {
    chatHost.mockReset()
  })
  const login = (id: string) =>
    join(antigravitySessionSlotDir(dir, id), ANTIGRAVITY_LEGACY_TOKEN_FILE)
  for (const { sessionId } of records) {
    const folder = antigravitySessionSlotDir(dir, sessionId)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const profile = await service.prepareProfile(sessionId === 'other' ? b : a)
    await copyAgyLoginIntoAppDataDir(folder, dir, true, {}, profile)
  }
  const { AGY_NO_LOGIN_MARKER } = await import('../login/agy-stranded-login')
  await writeFile(join(antigravitySessionSlotDir(dir, 'computer'), AGY_NO_LOGIN_MARKER), '')
  await service.removeAccount(a)
  await expect(readFile(login('stopped')).then(() => true)).rejects.toMatchObject({
    code: 'ENOENT'
  })
  for (const id of ['running', 'held', 'other', 'computer']) {
    expect(
      (await readFile(login(id), 'utf8')) ===
        (id === 'other' ? credential('b', 2) : credential('a'))
    ).toBe(true)
  }
})

privateTest('restores the original owner without clearing a usage sign-out', async () => {
  const { a, h, reopen, file } = await privateAccounts()
  const service = reopen()
  await service.selectAccount(a)
  await service.prepareProfile(a)
  await writeFile(file(a), credential('other'))
  await expect(service.prepareProfile(a, 'chat')).rejects.toThrow(/Sign in again/i)
  expect((await reopen().listAccounts()).activeAccountId).toBeNull()
  await writeFile(file(a), credential('a'))
  await reopen().prepareProfile(a)
  expect((await service.listAccounts()).activeAccountId).toBe(a)

  const vault = h.getVault()
  const saved = vault.accounts.find((account) => account.id === a)!
  saved.signedOutAt = saved.updatedAt
  await h.store.write(vault)
  await writeFile(file(a), credential('other'))
  await expect(service.prepareProfile(a, 'chat')).rejects.toThrow(/Sign in again/i)
  await writeFile(file(a), credential('a'))
  await service.prepareProfile(a)
  expect((await service.listAccounts()).activeAccountId).toBeNull()
})

privateTest('removes only the exact row login files without following links', async () => {
  const { a, b, reopen, file, app } = await privateAccounts()
  const service = reopen()
  await service.prepareProfile(a)
  await service.prepareProfile(b)
  const otherSlot = join(app(a), ANTIGRAVITY_UNIFIED_TOKEN_FILE)
  await symlink(file(b), otherSlot)
  const stage = join(app(a), '.orca-credential-switch')
  await mkdir(join(stage, 'archive'), { recursive: true })
  await writeFile(join(stage, 'held'), credential('a'))
  await rename(join(stage, 'held'), join(stage, 'archive', 'conflict'))
  await symlink(app(b), join(stage, 'link'))
  const temp = `${file(a)}.interrupted.tmp`
  await writeFile(temp, credential('a'))
  await service.removeAccount(a)
  await expect(readFile(file(a))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(stage)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(temp)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(otherSlot)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(file(b), 'utf8')).toBe(credential('b', 2))
})

privateTest(
  'imports a newer renewable login over an access-only copy of the same account',
  async () => {
    const saved = refreshedWithoutIdToken(3, '')
    const { a, h, reopen, row, file } = await privateAccounts(saved)
    const repair = credential('a', 5)
    h.setNative(repair)
    await reopen().prepareProfile(a)
    expect(row().credentials === repair).toBe(true)
    expect((await readFile(file(a), 'utf8')) === repair).toBe(true)
  }
)

privateTest('never trades a renewable login for a later access-only token', async () => {
  const { a, h, reopen, row, file } = await privateAccounts()
  const later = refreshedWithoutIdToken(9, '')
  h.setNative(later)
  const service = reopen()
  await service.prepareProfile(a)
  expect(await readFile(file(a), 'utf8')).toBe(credential('a'))
  await writeFile(file(a), later)
  await service.prepareProfile(a)
  expect(row().credentials).toBe(credential('a'))
  expect(await readFile(file(a), 'utf8')).toBe(later)
})

privateTest('does not import a computer login when the same grant names two rows', async () => {
  const { a, h, reopen, row } = await privateAccounts()
  const vault = h.getVault()
  vault.accounts[1].credentials = credential('b')
  await h.store.write(vault)
  h.setNative(refreshedWithoutIdToken(8))
  await reopen().prepareProfile(a)
  expect(row().credentials).toBe(credential('a'))
})

privateTest(
  'keeps terminal preferences replaced by older agy while sharing conversations across accounts',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'agy-home-'))
    onTestFinished(() => rm(home, { recursive: true, force: true }))
    const { linkTerminalFiles } = await import('../profiles/agy-terminal-profile')
    const prepare = async (id: string) => {
      const profile = join(home, id)
      const app = join(profile, 'antigravity-cli')
      await mkdir(app, { recursive: true })
      await linkTerminalFiles(profile, home)
      return app
    }
    const a = await prepare('a')
    await writeFile(join(a, 'conversations', 'first.db'), 'turn')
    await writeFile(join(a, 'draft'), '{"model":"local"}')
    await rename(join(a, 'draft'), join(a, 'settings.json'))
    const b = await prepare('b')
    await writeFile(join(b, 'settings.json'), '{"model":"shared"}')
    await prepare('a')
    expect(await readFile(join(a, 'settings.json'), 'utf8')).toBe('{"model":"local"}')
    expect(await readFile(join(b, 'conversations', 'first.db'), 'utf8')).toBe('turn')
  }
)

privateTest(
  'drops a quota answer after an automatic move away and back without touching the system login',
  async () => {
    const { a, b, h, reopen, row } = await privateAccounts()
    const service = reopen()
    const { AGY_HOST_SELECTION } = await import('./agy-account-selection')
    onTestFinished(() => AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] }))
    const write = h.store.write
    h.store.write = async (vault) => {
      await write(vault)
      AGY_HOST_SELECTION.note(vault)
    }
    await service.selectAccount(a)
    const { createAntigravityAccountUsageRecorderForService } =
      await import('../../rate-limits/providers/antigravity/antigravity-account-usage')
    const recorder = createAntigravityAccountUsageRecorderForService(service)
    const target = { runtime: 'host' as const, wslDistro: null }
    const before = await recorder.readSnapshot(target)
    expect(before.login?.accountId).toBe(a)
    const { prepareProfileUsage } = await import('./native-account-profile')
    await prepareProfileUsage(before.login!.profile!)
    const move = (source: string, to: string) =>
      service.selectAccount(to, undefined, { source, prepare: async () => () => {} })
    expect((await move(a, b)).activeAccountId).toBe(b)
    expect((await move(b, a)).activeAccountId).toBe(a)
    const limits = {
      provider: 'antigravity' as const,
      session: null,
      weekly: null,
      status: 'ok' as const,
      error: null,
      updatedAt: 123
    }
    expect((await recorder.finish(target, before.login!, limits))?.switched).toBe(true)
    expect(row().usage).toBeUndefined()
    const current = await recorder.readSnapshot(target)
    await prepareProfileUsage(current.login!.profile!)
    expect((await recorder.finish(target, current.login!, limits))?.account?.id).toBe(a)
    expect(row().usage?.[0].rateLimits.updatedAt).toBe(123)
    expect(h.getNative()).toBe(credential('b', 2))
  }
)
privateTest('recreates shared folders removed between terminal starts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agy-home-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const { linkTerminalFiles } = await import('../profiles/agy-terminal-profile')
  const app = antigravityProfileAppDataDir(home)
  await mkdir(app)
  await linkTerminalFiles(home, home)
  await rename(join(home, '.gemini'), join(home, 'old'))
  await linkTerminalFiles(home, home)
  await writeFile(join(app, 'conversations', 'first.db'), 'turn')
  expect(
    await readFile(join(home, '.gemini', 'antigravity-cli', 'conversations', 'first.db'), 'utf8')
  ).toBe('turn')
  await rename(join(app, 'brain'), join(home, 'old-link'))
  await mkdir(join(app, 'brain'))
  const note = join(app, 'brain', 'note')
  await writeFile(note, 'keep')
  await expect(linkTerminalFiles(home, home)).rejects.toThrow(/brain/)
  expect(await readFile(note, 'utf8')).toBe('keep')
})

privateTest('shares model and trusted folders in the first terminal after Add', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agy-home-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('HOME', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const { a, dir, reopen, app } = await privateAccounts()
  const shared = join(home, '.gemini', 'antigravity-cli')
  await mkdir(shared, { recursive: true })
  await writeFile(join(shared, 'settings.json'), '{"model":"previous"}')
  const staged = await reserveAntigravityProfile(dir, home)
  const cli = antigravityProfileAppDataDir(staged.dir)
  await mkdir(join(cli, 'conversations'))
  await writeFile(join(cli, ANTIGRAVITY_LEGACY_TOKEN_FILE), credential('a'), { mode: 0o600 })
  await rename(staged.dir, antigravityProfileDir(dir, a))
  await reopen().prepareProfile(a, 'terminal')
  const settings = '{"model":"new","trustedWorkspaces":["project"]}'
  await writeFile(join(shared, 'settings.json'), settings)
  expect(await readFile(join(app(a), 'settings.json'), 'utf8')).toBe(settings)
})

privateTest(
  'skips a changed folder owner both when choosing a backup and when committing it',
  async () => {
    const { a, b, h, file, reopen } = await privateAccounts()
    const { readAgySwitchBackups } = await import('./agy-quota-group')
    const { parseAntigravityNativeCredential } =
      await import('../credentials/native-credential-codec')
    const { AntigravitySelectionSuperseded } =
      await import('../credentials/native-account-selection-commit')
    const service = reopen()
    await service.selectAccount(a)
    const backups = () =>
      readAgySwitchBackups(
        h.getVault(),
        parseAntigravityNativeCredential,
        new Set(),
        0
      )?.backups.map(({ account }) => account.id)
    expect(backups()).toEqual([b])
    await service.prepareProfile(b)
    await writeFile(file(b), credential('other'))
    await expect(service.prepareProfile(b, 'chat')).rejects.toThrow(/Sign in again/i)
    expect.soft(backups()).toEqual([])
    await expect(
      service.selectAccount(b, undefined, { source: a, prepare: async () => () => {} })
    ).rejects.toBeInstanceOf(AntigravitySelectionSuperseded)
    expect(h.getVault().selectedAccountId).toBe(a)
  }
)

privateTest('finishes an automatic switch when a read queues during preparation', async () => {
  const { a, b, reopen } = await privateAccounts()
  const service = reopen()
  await service.selectAccount(a)
  let queued
  const state = await service.selectAccount(b, undefined, {
    source: a,
    prepare: async () => {
      queued = service.settled()
      return () => {}
    }
  })
  await queued
  expect(state.activeAccountId).toBe(b)
})

privateTest(
  'counts prepared and refused starts once, including unanswered keychain requests',
  async () => {
    const { bindAgyAccountResults } = await import('../../telemetry/agy-account-result')
    const { requireSavedAgyVersion } = await import('../antigravity-cli-version')
    const { a, b, h, reopen } = await privateAccounts()
    h.backend.readWithoutPrompt = async () => changedEntry()
    let telemetry: TelemetrySettings = {
      installId: 'test',
      existedBeforeTelemetryRelease: false
    }
    const store = {
      getSettings: () => ({ telemetry }),
      updateSettings: (next: { telemetry: typeof telemetry }) => {
        telemetry = next.telemetry
      }
    }
    bindAgyAccountResults(
      store,
      () => true,
      () => {}
    )
    onTestFinished(() =>
      bindAgyAccountResults(
        store,
        () => false,
        () => {}
      )
    )
    await reopen().prepareProfile(a, 'chat')
    for (const code of ['antigravityKeychainDenied', 'antigravityKeychainUnanswered'] as const) {
      await reopen(async () => {
        throw new AntigravityKeychainAccessError(code)
      }).prepareProfile(b)
    }
    await expect(reopen().prepareProfile('missing')).rejects.toThrow(/not found/)
    expect(() => requireSavedAgyVersion(null)).toThrow()
    expect(telemetry.agyAccounts?.counts).toEqual({
      prepared: 3,
      failed: 1,
      keychain: 2,
      unreadable_version: 1
    })
  }
)

vi.mock('../../runtime/rpc/methods/accounts/antigravity-chat-backend', () => ({
  restartIdleAgyChats: () => {},
  hostAgyInput: async () => ({ command: 'agy', env: {} }),
  withAntigravityChatBackend: async (_runtime: unknown, _target: unknown, state: unknown) => state
}))
vi.mock('../../runtime/rpc/methods/accounts/agy-login-change', () => ({
  forgetAgyLogin: () => {},
  refreshAntigravityUsageAfterSignIn: () => {}
}))
vi.mock('../antigravity-cli-version', async (original) => ({
  ...(await original<object>()),
  checkAgyTerminalVersion: vi.fn(async () => '1.6.5')
}))

privateTest.each([
  ['saved', 'allow'],
  ['saved', 'deny'],
  ['computer', 'timeout'],
  ['removed', 'allow'],
  ['automatic', 'allow'],
  ['version', 'allow'],
  ['quick', 'allow'],
  ['add', 'allow']
])('keeps the right account after %s and a late %s', async (choice, answer) => {
  const { selectAntigravityAccount } =
    await import('../../runtime/rpc/methods/accounts/antigravity-account-select')
  const host = await import('./native-account-host')
  const { a, b, h, reopen } = await privateAccounts()
  const { AGY_HOST_SELECTION: selection } = await import('./agy-account-selection')
  const pause = choice !== 'version' && choice !== 'quick'
  h.backend.readWithoutPrompt = async () => (pause ? changedEntry() : { credential: null })
  const question = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const service = reopen(async () => {
    question.resolve()
    await release.promise
    if (answer !== 'allow') {
      throw new AntigravityKeychainAccessError(
        answer === 'deny' ? 'antigravityKeychainDenied' : 'antigravityKeychainUnanswered'
      )
    }
    return h.backend.read()
  })
  await service.selectAccount(b)
  const getter = vi.spyOn(host, 'getAntigravityAccountService').mockResolvedValue(service)
  onTestFinished(() => {
    getter.mockRestore()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the host store and usage hooks are read during selection with the chat backend mocked.
  const runtime = {
    parts: {
      host: { requireStore: () => undefined, accounts: { usageRateLimits: () => undefined } },
      usageLimits: { onAntigravityAccountSwitched: async () => ({}) }
    }
  } as unknown as Parameters<typeof selectAntigravityAccount>[1]
  const pick = (accountId: string | null) =>
    selectAntigravityAccount({ target: { runtime: 'host' }, accountId }, runtime)
  selection.note(h.getVault())
  onTestFinished(() => selection.note({ accounts: [], selectedAccountId: null }))
  if (choice === 'version') {
    const version = await import('../antigravity-cli-version')
    vi.mocked(version.checkAgyTerminalVersion).mockImplementationOnce(async () => {
      question.resolve()
      await release.promise
      return '1.6.5'
    })
  }
  if (choice === 'quick') {
    const select = service.selectAccount.bind(service)
    vi.spyOn(service, 'selectAccount').mockImplementationOnce(async (...args) => {
      question.resolve()
      const done = await select(...args)
      selection.note(h.getVault())
      return done
    })
  }
  const pending = pick(a)
  await question.promise
  let latest: string | null = b
  if (choice === 'removed') {
    await expect(pick('removed')).rejects.toThrow(/not found/)
    latest = a
  } else if (choice === 'automatic' || choice === 'version' || choice === 'add') {
    const vault = h.getVault()
    vault.accounts.push({
      ...vault.accounts[0],
      id: 'C',
      subject: 'c',
      email: 'c@example.invalid',
      credentials: credential('c', 3)
    })
    await h.store.write(vault)
    if (choice === 'add') {
      await service.selectAccount('C')
      const { createAgySignInHost } =
        await import('../../runtime/rpc/methods/accounts/agy-sign-in-host')
      const signIn = createAgySignInHost(
        runtime,
        { clear: () => {}, saveCurrent: async () => true, readReplacing: () => null },
        'changeAccount',
        service.profileLogin()
      )
      await signIn.signedIn('changeAccount')
      latest = 'C'
    } else {
      await service.selectAccount('C', undefined, { source: b, prepare: async () => () => {} })
      selection.note(h.getVault())
      latest = a
    }
  } else {
    latest = choice === 'computer' ? null : b
    expect((await pick(latest)).selectedAccountId).toBe(latest)
  }
  release.resolve()
  const state = await pending
  if (choice !== 'quick') {
    expect(state.selectedAccountId).toBe(latest)
  }
  expect(h.getVault().selectedAccountId).toBe(latest)
})
