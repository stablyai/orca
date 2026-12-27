import { expect, it, vi } from 'vitest'
import type * as ClaudeAccountFolder from '../../sign-in/claude-account-folder'
import type { ClaudeProfileRouterSettings } from '../routing/claude-profile-router'
import { ClaudeWslProfileRouter } from './claude-profile-wsl-router'

const { getWslHomeAsync, readClaudeFolderLoginAsync, lstat } = vi.hoisted(() => ({
  getWslHomeAsync: vi.fn(),
  readClaudeFolderLoginAsync: vi.fn(),
  lstat: vi.fn()
}))

vi.mock('node:fs/promises', () => ({
  lstat,
  readFile: vi.fn(async () => '')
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
  readClaudeFolderLoginAsync.mockResolvedValue({ email: SAVED_ACCOUNT.email })
  lstat.mockImplementation(async (path: string) =>
    path.endsWith('profile.json') ? { isFile: () => true } : null
  )
  guest.run.mockResolvedValue({ code: 0, stdout: '' })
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

it('re-prepares and returns the newly selected WSL account when selection switches during setup', async () => {
  const accountB = {
    ...SAVED_ACCOUNT,
    id: 'acct-2',
    email: 'bob@example.com',
    accountUuid: 'uuid-bob',
    managedAuthPath: '/home/alice/.orca/claude-profiles/acct-2'
  }
  let activeId = SAVED_ACCOUNT.id
  getWslHomeAsync.mockResolvedValue(String.raw`\\wsl.localhost\Ubuntu\home\alice`)
  readClaudeFolderLoginAsync.mockImplementation(async (path: string) =>
    path.includes('acct-2') ? { email: accountB.email } : { email: SAVED_ACCOUNT.email }
  )
  lstat.mockResolvedValue(null)
  guest.run.mockResolvedValue({ code: 0, stdout: '' })
  guest.guard.mockReset().mockResolvedValue(undefined)

  const setupA = Promise.withResolvers<void>()
  const setupIds: string[] = []
  guest.helper.mockReset().mockImplementation(async ({ input, helperArgs }) => {
    if (!input) {
      const id = String(helperArgs[2] ?? '')
      setupIds.push(id)
      if (id === SAVED_ACCOUNT.id) {
        await setupA.promise
      }
    }
    return ''
  })

  const router = new ClaudeWslProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: [SAVED_ACCOUNT, accountB],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: activeId } },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    dataRoot: '/tmp/orca-data'
  })

  const launch = router.prepareLaunch('Ubuntu')
  await vi.waitFor(() => expect(setupIds).toEqual(['acct-1']))
  activeId = accountB.id
  setupA.resolve()

  const prep = await launch
  expect(setupIds).toEqual(['acct-1', 'acct-2'])
  expect(prep.provenance).toBe('profile:acct-2:wsl:Ubuntu')
  expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBe(
    '/home/alice/.local/share/orca/claude-profiles/acct-2/home'
  )
  const lastPointerInput = guest.run.mock.calls.at(-1)?.[0]?.input
  expect(lastPointerInput).toBe('/home/alice/.local/share/orca/claude-profiles/acct-2/home')
})

it('fails instead of returning an unprepared WSL account when selection keeps switching past retries', async () => {
  const accounts = ['acct-1', 'acct-2', 'acct-3', 'acct-4'].map((id) => ({
    ...SAVED_ACCOUNT,
    id,
    email: `${id}@example.com`,
    accountUuid: `uuid-${id}`,
    managedAuthPath: `/home/alice/.orca/claude-profiles/${id}`
  }))
  let activeIndex = 0
  getWslHomeAsync.mockResolvedValue(String.raw`\\wsl.localhost\Ubuntu\home\alice`)
  readClaudeFolderLoginAsync.mockImplementation(async (path: string) => ({
    email: `${accounts.find((a) => path.includes(a.id))?.id ?? 'acct-1'}@example.com`
  }))
  lstat.mockResolvedValue(null)
  guest.run.mockResolvedValue({ code: 0, stdout: '' })
  guest.guard.mockReset().mockResolvedValue(undefined)
  guest.helper.mockReset().mockImplementation(async ({ input }) => {
    if (!input) {
      activeIndex = Math.min(activeIndex + 1, accounts.length - 1)
    }
    return ''
  })

  const router = new ClaudeWslProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: accounts,
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: {
        host: null,
        wsl: { ubuntu: accounts[activeIndex]?.id ?? null }
      },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    dataRoot: '/tmp/orca-data'
  })

  await expect(router.prepareLaunch('Ubuntu')).rejects.toThrow(
    'The selected Claude account could not be set up. Try again or choose another account.'
  )
})

it('re-prepares when WSL selection switches during the post-pointer routing check', async () => {
  const accountB = {
    ...SAVED_ACCOUNT,
    id: 'acct-2',
    email: 'bob@example.com',
    accountUuid: 'uuid-bob',
    managedAuthPath: '/home/alice/.orca/claude-profiles/acct-2'
  }
  let activeId = SAVED_ACCOUNT.id
  let switchedAfterPointer = false
  getWslHomeAsync.mockResolvedValue(String.raw`\\wsl.localhost\Ubuntu\home\alice`)
  lstat.mockImplementation(async (path: string) =>
    path.endsWith('profile.json') ? { isFile: () => true } : null
  )
  guest.run.mockReset().mockResolvedValue({ code: 0, stdout: '' })
  guest.guard.mockReset().mockResolvedValue(undefined)
  guest.helper.mockReset().mockResolvedValue('')
  readClaudeFolderLoginAsync.mockImplementation(async (path: string) => {
    if (guest.run.mock.calls.length > 0 && !switchedAfterPointer) {
      switchedAfterPointer = true
      activeId = accountB.id
    }
    return path.includes('acct-2') ? { email: accountB.email } : { email: SAVED_ACCOUNT.email }
  })

  const router = new ClaudeWslProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: [SAVED_ACCOUNT, accountB],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: activeId } },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    dataRoot: '/tmp/orca-data'
  })

  const prep = await router.prepareLaunch('Ubuntu')
  expect(prep.provenance).toBe('profile:acct-2:wsl:Ubuntu')
  expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBe(
    '/home/alice/.local/share/orca/claude-profiles/acct-2/home'
  )
  expect(guest.run.mock.calls.at(-1)?.[0]?.input).toBe(
    '/home/alice/.local/share/orca/claude-profiles/acct-2/home'
  )
})
