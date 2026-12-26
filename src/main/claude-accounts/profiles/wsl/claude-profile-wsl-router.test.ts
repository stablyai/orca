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
