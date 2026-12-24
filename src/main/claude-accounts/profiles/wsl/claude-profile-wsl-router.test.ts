import { beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('ClaudeWslProfileRouter readingAccount attribution', () => {
  beforeEach(() => {
    getWslHomeAsync.mockReset().mockResolvedValue('\\\\wsl.localhost\\Ubuntu\\home\\alice')
    readClaudeFolderLoginAsync.mockReset()
    lstat.mockReset().mockResolvedValue({ isDirectory: () => true })
  })

  it('stamps the saved account id when reusing a matching System default login', async () => {
    readClaudeFolderLoginAsync.mockImplementation(async (statePath: string) =>
      statePath.endsWith('\\home\\alice\\.claude.json')
        ? { email: 'alice@example.com', accountUuid: 'uuid-alice', organizationUuid: 'org-1' }
        : null
    )
    const router = makeRouter({
      claudeManagedAccounts: [SAVED_ACCOUNT],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } }
    })

    const active = await router.preparation('Ubuntu')
    expect(active.envPatch.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(active.readingAccount).toEqual({
      accountId: 'acct-1',
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })

    const inactive = await router.accountUsagePreparation('Ubuntu', 'acct-1')
    expect(inactive.readingAccount).toEqual({
      accountId: 'acct-1',
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })
  })

  it('keeps System default readingAccount null when no saved account is selected', async () => {
    readClaudeFolderLoginAsync.mockResolvedValue({
      email: 'other@example.com',
      accountUuid: 'uuid-other',
      organizationUuid: 'org-2'
    })
    const router = makeRouter({
      claudeManagedAccounts: [SAVED_ACCOUNT],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: null } }
    })

    const prep = await router.preparation('Ubuntu')
    expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(prep.readingAccount).toEqual({
      accountId: null,
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })
  })

  it('routes to the saved profile when guest System default is another login', async () => {
    readClaudeFolderLoginAsync.mockImplementation(async (statePath: string) =>
      statePath.endsWith('\\home\\alice\\.claude.json')
        ? { email: 'other@example.com', accountUuid: 'uuid-other', organizationUuid: 'org-2' }
        : null
    )
    const router = makeRouter({
      claudeManagedAccounts: [SAVED_ACCOUNT],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } }
    })

    const prep = await router.preparation('Ubuntu')
    expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBeTruthy()
    expect(prep.readingAccount).toEqual({
      accountId: 'acct-1',
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })
  })
})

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

it('retries unavailable checks and refuses only an explicit failure', async () => {
  const router = savedRouter()
  guest.helper.mockImplementation(async ({ input }) => (input ? 'failed' : ''))
  await expect(router.prepareLaunch('Ubuntu')).rejects.toMatchObject({
    reason: 'claudeAccountSetupFailed'
  })
  guest.helper.mockImplementation(async ({ input }) => {
    if (!input) {
      return ''
    }
    throw new Error('missing')
  })
  await router.prepareLaunch('Ubuntu')
  guest.guard.mockRejectedValue(new Error('stopped'))
  await router.prepareLaunch('Ubuntu')
})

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

it('launches again without waiting for a retry, which still waits for refresh', async () => {
  const router = savedRouter()
  const setup = Promise.withResolvers<string>()
  const retry = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  let checking = 0
  guest.helper.mockImplementation(async ({ input }) => {
    if (!input) {
      return setup.promise
    }
    if (++checking === 1) {
      return 'retry'
    }
    started.resolve()
    return retry.promise
  })
  await router.prepareLaunch('Ubuntu')
  vi.useFakeTimers()
  try {
    const launched: number[] = []
    const launch = () => router.prepareLaunch('Ubuntu').then(() => launched.push(checking))
    const second = launch()
    await vi.advanceTimersByTimeAsync(0)
    expect(launched).toEqual([1])
    setup.resolve('')
    await started.promise
    const third = launch()
    await vi.advanceTimersByTimeAsync(0)
    expect(launched).toEqual([1, 2])
    await Promise.all([second, third])
  } finally {
    setup.resolve('')
    retry.resolve('done')
    vi.useRealTimers()
  }
})

it('refuses account setup during and after its removal', async () => {
  const router = savedRouter()
  const rm = Promise.withResolvers<{ code: number; stdout: string }>()
  const events: string[] = []
  guest.run.mockImplementation(async ({ script }: { script: string }) => {
    if (!script.startsWith('rm -rf')) {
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

it('starts no guest check while the defaults hold a key, and checks once it is removed', async () => {
  savedRouter()
  let defaults: Record<string, string> = { ANTHROPIC_API_KEY: 'fixture' }
  let checks = 0
  guest.helper.mockImplementation(async ({ input }) => {
    checks += input ? 1 : 0
    return input ? 'done' : ''
  })
  const router = () =>
    new ClaudeWslProfileRouter({
      getSettings: () => ({
        claudeManagedAccounts: [SAVED_ACCOUNT],
        activeClaudeManagedAccountId: null,
        activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } },
        agentDefaultEnv: { claude: defaults },
        agentStatusHooksEnabled: false,
        disabledTuiAgents: []
      }),
      dataRoot: '/tmp/orca-data'
    })
  const running = router()
  await running.prepareLaunch('Ubuntu')
  await running.prepareLaunch('Ubuntu')
  expect(checks).toBe(0)
  defaults = {}
  await running.prepareLaunch('Ubuntu')
  expect(checks).toBe(1)
  // Saved accounts ignore the OAuth token, and Linux ignores a differently cased name.
  defaults = { CLAUDE_CODE_OAUTH_TOKEN: 'fixture', anthropic_api_key: 'fixture' }
  await router().prepareLaunch('Ubuntu')
  expect(checks).toBe(2)
})
