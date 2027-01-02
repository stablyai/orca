import { expect, it, vi } from 'vitest'
import type * as ClaudeAccountFolder from '../../sign-in/claude-account-folder'
import type { ClaudeProfileRouterSettings } from '../routing/claude-profile-router'
import { WslAddressChecks } from './claude-profile-wsl-address'
import { ClaudeWslProfileRouter } from './claude-profile-wsl-router'

const { getWslHomeAsync, readClaudeFolderLoginAsync, lstat, readFile } = vi.hoisted(() => ({
  getWslHomeAsync: vi.fn(),
  readClaudeFolderLoginAsync: vi.fn(),
  lstat: vi.fn(),
  readFile: vi.fn(async () => '')
}))

vi.mock('node:fs/promises', () => ({
  lstat,
  readFile
}))

vi.mock('../../../wsl/discovery/distro-catalog', () => ({
  getWslHomeAsync,
  listRunningWslDistrosAsync: vi.fn(async () => [])
}))

vi.mock('../../sign-in/claude-account-folder', async (importOriginal) => {
  const actual = await importOriginal<typeof ClaudeAccountFolder>()
  return {
    ...actual,
    readClaudeFolderLoginAsync
  }
})

const SAVED_ACCOUNT = {
  id: 'acct-1',
  email: 'alice@example.com',
  accountUuid: 'uuid-alice',
  organizationUuid: 'org-1',
  authMethod: 'subscription-oauth' as const,
  managedAuthPath: '/home/alice/.orca/claude-profiles/acct-1',
  managedAuthRuntime: 'wsl' as const,
  wslDistro: 'Ubuntu',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
}

type TestRouterSettings = Pick<
  ClaudeProfileRouterSettings,
  | 'claudeManagedAccounts'
  | 'activeClaudeManagedAccountId'
  | 'activeClaudeManagedAccountIdsByRuntime'
>

function makeRouter(settings: TestRouterSettings) {
  return new ClaudeWslProfileRouter({
    getSettings: () => ({
      ...settings,
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    dataRoot: '/tmp/orca-data'
  })
}

const guest = vi.hoisted(() => ({ helper: vi.fn(), run: vi.fn(), guard: vi.fn() }))
vi.mock('../../../wsl/execution/wsl-guest-node-helper', () => ({
  runWslGuestNodeHelper: guest.helper
}))
vi.mock('../../../wsl/execution/wsl-runner', () => ({ runWslProcess: guest.run }))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  assertWslUncPathRunning: guest.guard
}))

function savedRouter() {
  getWslHomeAsync.mockResolvedValue(String.raw`\\wsl.localhost\Ubuntu\home\alice`)
  readClaudeFolderLoginAsync.mockReset().mockResolvedValue({ email: SAVED_ACCOUNT.email })
  lstat.mockImplementation(async (path: string) =>
    path.endsWith('profile.json') ? { isFile: () => true } : null
  )
  readFile.mockReset().mockResolvedValue('')
  guest.run.mockReset().mockResolvedValue({ code: 0, stdout: '' })
  guest.guard.mockReset().mockResolvedValue(undefined)
  guest.helper.mockReset().mockResolvedValue('')
  return makeRouter({
    claudeManagedAccounts: [SAVED_ACCOUNT],
    activeClaudeManagedAccountId: null,
    activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } }
  })
}

it('shares a slow guest check across launches and joins it before setup and removal', async () => {
  vi.useFakeTimers()
  try {
    const router = savedRouter()
    const pending = Promise.withResolvers<string>()
    const events: string[] = []
    guest.helper.mockImplementation(async ({ input }) => {
      events.push(input ? 'check' : 'setup')
      return input ? pending.promise : ''
    })
    const launches = Promise.all(Array.from({ length: 100 }, () => router.prepareLaunch('Ubuntu')))
    await vi.advanceTimersByTimeAsync(2100)
    expect(events).toEqual(['check'])
    await launches
    const removal = router
      .removeAccount('Ubuntu', SAVED_ACCOUNT.id)
      .then(() => events.push('removed'))
    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual(['check'])
    pending.resolve('done')
    await removal
    expect(events).toEqual(['check', 'setup', 'removed'])
  } finally {
    vi.useRealTimers()
  }
})

it('refuses account setup during and after its removal', async () => {
  const router = savedRouter()
  const rm = Promise.withResolvers<{ code: number; stdout: string }>()
  const events: string[] = []
  guest.run.mockImplementation(async ({ script }: { script: string }) => {
    if (!script.includes('rm -rf -- "$1"')) {
      return { code: 0, stdout: '' }
    }
    events.push('rm')
    return rm.promise
  })
  guest.helper.mockImplementation(async ({ input }) => {
    if (!input) {
      events.push('setup')
    }
    return ''
  })
  const removal = router.removeAccount('Ubuntu', SAVED_ACCOUNT.id)
  await vi.waitFor(() => expect(events).toEqual(['rm']))
  await expect(router.prepareAccount('Ubuntu', SAVED_ACCOUNT.id)).rejects.toThrow()
  rm.resolve({ code: 0, stdout: '' })
  await expect(removal).resolves.toBe(true)
  await expect(router.prepareAccount('Ubuntu', SAVED_ACCOUNT.id)).rejects.toThrow()
  expect(events).toEqual(['rm'])
})

it('uses guest System default without setup for unsaved, host, or other-distro WSL selections while keeping sign-in', async () => {
  savedRouter()
  const hostAccount = {
    ...SAVED_ACCOUNT,
    id: 'host-acct',
    managedAuthRuntime: 'host' as const,
    wslDistro: undefined
  }
  const debianAccount = { ...SAVED_ACCOUNT, id: 'debian-acct', wslDistro: 'Debian' }
  for (const selectedId of ['ghost', 'host-acct', 'debian-acct']) {
    guest.helper.mockClear()
    const router = makeRouter({
      claudeManagedAccounts: [SAVED_ACCOUNT, hostAccount, debianAccount],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: selectedId } }
    })
    const prep = await router.prepareLaunch('Ubuntu')
    expect(prep.provenance).toBe('wsl:Ubuntu:system')
    expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(
      guest.helper.mock.calls.filter(
        ([call]) => call.helperArgs.length !== 4 || call.helperArgs[2] !== 'check:address'
      )
    ).toEqual([])
    expect(guest.helper.mock.calls.flatMap((c) => c[0].helperArgs)).not.toContain(selectedId)
  }
  // Legacy saved WSL account without stored distro keeps routing as in v1.4.323.
  const legacyWsl = { ...SAVED_ACCOUNT, id: 'legacy-wsl', wslDistro: undefined }
  const legacyRouter = makeRouter({
    claudeManagedAccounts: [legacyWsl],
    activeClaudeManagedAccountId: null,
    activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'legacy-wsl' } }
  })
  const legacyPrep = await legacyRouter.prepareLaunch('Ubuntu')
  expect(legacyPrep.provenance).toBe('profile:legacy-wsl:wsl:Ubuntu')
  expect(legacyPrep.envPatch.CLAUDE_CONFIG_DIR).toBe(
    '/home/alice/.local/share/orca/claude-profiles/legacy-wsl/home'
  )

  // Control: sign-in in progress still runs guest setup for a provisional ID.
  guest.helper.mockClear()
  const router = makeRouter({
    claudeManagedAccounts: [],
    activeClaudeManagedAccountId: null,
    activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: {} }
  })
  await router.prepareAccount('Ubuntu', 'signin-provisional')
  expect(guest.helper).toHaveBeenCalledWith(
    expect.objectContaining({
      distro: 'Ubuntu',
      helperArgs: ['/home/alice', 'Ubuntu', 'signin-provisional']
    })
  )
})

it('sets up the folder for a launch that joined a background setup the distro stop ended', async () => {
  vi.useFakeTimers()
  try {
    const router = savedRouter()
    lstat.mockResolvedValue(null)
    const nextStep = Promise.withResolvers<void>()
    guest.helper.mockImplementation(async ({ input, requireRunning }) => {
      if (!input && requireRunning) {
        await nextStep.promise
        throw new Error('made-up stop')
      }
      return ''
    })
    await router.publish('Ubuntu')
    const launch = router.prepareLaunch('Ubuntu')
    await vi.advanceTimersByTimeAsync(1)
    nextStep.resolve()
    await expect(launch).resolves.toMatchObject({ provenance: 'profile:acct-1:wsl:Ubuntu' })
  } finally {
    vi.useRealTimers()
  }
})

it('prepares and returns the newly selected WSL account when selection switches during setup', async () => {
  savedRouter()
  lstat.mockResolvedValue(null)
  const secondAccount = {
    ...SAVED_ACCOUNT,
    id: 'acct-2',
    email: 'bob@example.com',
    accountUuid: 'uuid-bob',
    managedAuthPath: '/home/alice/.orca/claude-profiles/acct-2'
  }
  let activeId = SAVED_ACCOUNT.id
  const router = new ClaudeWslProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: [SAVED_ACCOUNT, secondAccount],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: activeId } },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    dataRoot: '/tmp/orca-data'
  })
  const firstSetup = Promise.withResolvers<void>()
  const events: string[] = []
  guest.helper.mockImplementation(async ({ helperArgs, input }) => {
    if (input) {
      return 'done'
    }
    const accountId = helperArgs[2]
    events.push(`setup:${accountId}`)
    if (accountId === SAVED_ACCOUNT.id) {
      await firstSetup.promise
    }
    return ''
  })
  guest.run.mockImplementation(async ({ input }) => {
    events.push(`pointer:${input}`)
    return { code: 0, stdout: '' }
  })

  const launch = router.prepareLaunch('Ubuntu')
  await vi.waitFor(() => expect(events).toEqual(['setup:acct-1']))
  activeId = secondAccount.id
  firstSetup.resolve()

  const secondHome = '/home/alice/.local/share/orca/claude-profiles/acct-2/home'
  await expect(launch).resolves.toMatchObject({
    provenance: 'profile:acct-2:wsl:Ubuntu',
    envPatch: expect.objectContaining({ CLAUDE_CONFIG_DIR: secondHome }),
    readingAccount: { accountId: 'acct-2', runtime: 'wsl', wslDistro: 'Ubuntu' }
  })
  expect(events).toEqual(['setup:acct-1', 'setup:acct-2', `pointer:${secondHome}`])
})

it('clears the pointer when the same account signs in to plain Claude during first setup or a ready-folder address check', async () => {
  const readyRouter = savedRouter()
  const firstHome = '/home/alice/.local/share/orca/claude-profiles/acct-1/home'
  let pointer = firstHome
  readFile.mockImplementation(async () => pointer)

  // Steady-state launch with a ready folder checks login twice (resolve + pre-pointer write), matching main.
  await readyRouter.prepareLaunch('Ubuntu')
  expect(readClaudeFolderLoginAsync).toHaveBeenCalledTimes(2)

  // First setup: no login in the account folder, then the same person signs in to plain ~/.claude.
  const coldRouter = savedRouter()
  readFile.mockImplementation(async () => pointer)
  lstat.mockResolvedValue(null)
  let systemLogin: { email: string } | null = null
  readClaudeFolderLoginAsync.mockImplementation(async (path: string) =>
    path.includes('claude-profiles') ? null : systemLogin
  )
  const firstSetup = Promise.withResolvers<void>()
  const writes: string[] = []
  guest.helper.mockImplementation(async ({ input }) => {
    if (input) {
      return 'done'
    }
    await firstSetup.promise
    return ''
  })
  guest.run.mockImplementation(async ({ input }) => {
    writes.push(input)
    pointer = input
    return { code: 0, stdout: '' }
  })

  const launch = coldRouter.prepareLaunch('Ubuntu')
  await vi.waitFor(() =>
    expect(guest.helper).toHaveBeenCalledWith(
      expect.objectContaining({ helperArgs: ['/home/alice', 'Ubuntu', 'acct-1'] })
    )
  )
  systemLogin = { email: SAVED_ACCOUNT.email }
  firstSetup.resolve()

  await launch
  expect(writes).toEqual([''])
  expect(pointer).toBe('')

  // Ready folder: no login in the account folder, then the same person signs in to plain ~/.claude during address check.
  const addressCheckRouter = savedRouter()
  pointer = firstHome
  readFile.mockImplementation(async () => pointer)
  systemLogin = null
  readClaudeFolderLoginAsync.mockImplementation(async (path: string) =>
    path.includes('claude-profiles') ? null : systemLogin
  )
  const addressCheck = Promise.withResolvers<string>()
  const readyWrites: string[] = []
  guest.helper.mockImplementation(async ({ input }) => (input ? addressCheck.promise : ''))
  guest.run.mockImplementation(async ({ input }) => {
    readyWrites.push(input)
    pointer = input
    return { code: 0, stdout: '' }
  })

  const readyLaunch = addressCheckRouter.prepareLaunch('Ubuntu')
  await vi.waitFor(() =>
    expect(guest.helper).toHaveBeenCalledWith(
      expect.objectContaining({
        helperArgs: ['/home/alice', 'Ubuntu', 'check:address', 'acct-1']
      })
    )
  )
  systemLogin = { email: SAVED_ACCOUNT.email }
  addressCheck.resolve('done')

  await readyLaunch
  expect(readyWrites).toEqual([''])
  expect(pointer).toBe('')
})

it('retries and returns the newly selected WSL account when selection switches during pointer write', async () => {
  savedRouter()
  const secondAccount = {
    ...SAVED_ACCOUNT,
    id: 'acct-2',
    email: 'bob@example.com',
    accountUuid: 'uuid-bob',
    managedAuthPath: '/home/alice/.orca/claude-profiles/acct-2'
  }
  const firstHome = '/home/alice/.local/share/orca/claude-profiles/acct-1/home'
  const secondHome = '/home/alice/.local/share/orca/claude-profiles/acct-2/home'
  let activeId = SAVED_ACCOUNT.id
  let pointer = ''
  readFile.mockImplementation(async () => pointer)
  const router = new ClaudeWslProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: [SAVED_ACCOUNT, secondAccount],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: activeId } },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    dataRoot: '/tmp/orca-data'
  })
  const firstWrite = Promise.withResolvers<void>()
  const writes: string[] = []
  guest.run.mockImplementation(async ({ input }) => {
    writes.push(input)
    if (input === firstHome) {
      await firstWrite.promise
    }
    pointer = input
    return { code: 0, stdout: '' }
  })

  const launch = router.prepareLaunch('Ubuntu')
  await vi.waitFor(() => expect(writes).toEqual([firstHome]))
  activeId = secondAccount.id
  firstWrite.resolve()

  await expect(launch).resolves.toMatchObject({
    provenance: 'profile:acct-2:wsl:Ubuntu',
    envPatch: expect.objectContaining({ CLAUDE_CONFIG_DIR: secondHome }),
    readingAccount: { accountId: 'acct-2', runtime: 'wsl', wslDistro: 'Ubuntu' }
  })
  expect(writes).toEqual([firstHome, secondHome])
  expect(pointer).toBe(secondHome)
})

it('keeps the new pointer if a push switches accounts during the running check and setup fails', async () => {
  savedRouter()
  lstat.mockResolvedValue(null)
  const wsl = { ubuntu: SAVED_ACCOUNT.id }
  const settings = {
    claudeManagedAccounts: [SAVED_ACCOUNT],
    activeClaudeManagedAccountId: null,
    activeClaudeManagedAccountIdsByRuntime: { host: null, wsl }
  }
  const router = makeRouter(settings)
  let pointer = ''
  readFile.mockImplementation(async () => pointer)
  guest.run.mockImplementation(async ({ input }) => {
    pointer = input
    return { code: 0, stdout: '' }
  })
  guest.helper.mockImplementation(async ({ helperArgs, input }) => {
    if (input) {
      return 'done'
    }
    if (helperArgs[2] === 'acct-2') {
      throw new Error('second account setup failed')
    }
    guest.guard.mockImplementationOnce(async () => {
      settings.claudeManagedAccounts = [SAVED_ACCOUNT, { ...SAVED_ACCOUNT, id: 'acct-2' }]
      wsl.ubuntu = 'acct-2'
      await router.publish('Ubuntu')
    })
    return ''
  })

  await expect(router.prepareLaunch('Ubuntu', 'push')).rejects.toMatchObject({
    reason: 'claudeAccountSetupFailed'
  })
  expect(pointer).toBe('/home/alice/.local/share/orca/claude-profiles/acct-2/home')
})

it('never touches a distro that stopped during a usage read', async () => {
  // The background address scan checks for itself and would interleave here.
  const scan = vi.spyOn(WslAddressChecks.prototype, 'scan').mockResolvedValue()
  let touches = 0
  let stopAfter = Infinity
  const late: string[] = []
  const touch =
    <T>(name: string, answer: T) =>
    async () => {
      if (touches >= stopAfter) {
        late.push(name)
      }
      touches += 1
      return answer
    }
  const read = async (usage: 'selected' | 'other', stop: number): Promise<number> => {
    const router = savedRouter()
    touches = 0
    stopAfter = stop
    const requireRunning = async () => {
      if (touches >= stopAfter) {
        throw new Error('stopped')
      }
    }
    guest.guard.mockImplementation(requireRunning)
    getWslHomeAsync.mockImplementation(touch('home', String.raw`\\wsl.localhost\Ubuntu\home\alice`))
    // No own login yet, so System default's is read too.
    readClaudeFolderLoginAsync.mockImplementation(touch('login', null))
    lstat.mockImplementation(touch('stat', { isDirectory: () => true }))
    await (usage === 'selected'
      ? router.preparation('Ubuntu')
      : router.accountUsagePreparation('Ubuntu', SAVED_ACCOUNT.id, requireRunning))
    return touches
  }
  for (const [usage, total] of [
    ['selected', 4],
    ['other', 3]
  ] as const) {
    await expect(read(usage, Infinity)).resolves.toBe(total)
    for (let stop = 0; stop < total; stop += 1) {
      await read(usage, stop).catch(() => {})
    }
  }
  scan.mockRestore()
  expect(late).toEqual([])
})
