import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ClaudeAccountFolder from '../../sign-in/claude-account-folder'
import type { ClaudeProfileRouterSettings } from '../routing/claude-profile-router'
import { ClaudeWslProfileRouter } from './claude-profile-wsl-router'

const { getWslHomeAsync, readClaudeFolderLoginAsync, lstat, readFile, guest } = vi.hoisted(() => ({
  getWslHomeAsync: vi.fn(),
  readClaudeFolderLoginAsync: vi.fn(),
  readFile: vi.fn(),
  guest: vi.fn(),
  lstat: vi.fn()
}))

vi.mock('node:fs/promises', () => ({
  lstat,
  readFile
}))

vi.mock('../../../wsl/execution/wsl-runner', () => ({ runWslProcess: guest }))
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

  it('publishes the selected guest home even if ordinary refresh fails', async () => {
    let pointer = '/previous'
    readClaudeFolderLoginAsync.mockResolvedValue({ email: SAVED_ACCOUNT.email })
    lstat.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    readFile.mockImplementation(async () => pointer)
    guest.mockImplementation(async ({ input }) => {
      pointer = input
      return { code: 0, stdout: '' }
    })
    const router = new ClaudeWslProfileRouter({
      dataRoot: '/data',
      getSettings: () => ({
        claudeManagedAccounts: [SAVED_ACCOUNT],
        activeClaudeManagedAccountId: null,
        activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } },
        disabledTuiAgents: [],
        agentStatusHooksEnabled: false
      }),
      runSetup: async () => {
        throw new Error('refresh unavailable')
      }
    })
    await router.publish('Ubuntu')
    expect(pointer).toBe('/home/alice/.local/share/orca/claude-profiles/acct-1/home')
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
