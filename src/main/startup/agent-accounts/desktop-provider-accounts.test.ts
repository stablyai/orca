import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { withClaudeProfileTerminalEnv } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeProfileTranscriptDirs } from '../../claude-usage/transcript-file-discovery'
import { createCodexSessionMigrationScheduler } from '../../codex/history/backfill/codex-session-migration-scheduler'
import { Store } from '../../persistence/loading-store/store'
import { createDesktopProviderAccounts } from './desktop-provider-accounts'

vi.mock('../pty-startup/main-process-pty-startup', () => ({
  loadCodexPtyRecorder: async () => undefined
}))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile() {}, prepareProfile() {} })
}))
vi.mock('../../providers/accounts/desktop-provider-account-services', () => ({
  createDesktopProviderAccountServices: () => ({ migration, stopUsagePolicySync() {} })
}))

let migration: ReturnType<typeof createCodexSessionMigrationScheduler>
let root: string
let quitting = false
let accounts: ReturnType<typeof createDesktopProviderAccounts>
beforeEach(async () => {
  root = await mkdtemp(join(getAppEnvironment().getPath('userData'), 'profile-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  vi.stubEnv('SHELL', 'bash')
  const settings = {
    ...getDefaultSettings(root),
    agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: join(root, 'custom') } }
  }
  const store = new Store({
    serializedState: JSON.stringify({
      settings,
      ui: { statusBarVisible: false },
      onboarding: { closedAt: 1 }
    })
  })
  quitting = false
  accounts = createDesktopProviderAccounts(store, () => quitting)
  await accounts.initialize(root)
})
afterEach(() => {
  accounts.dispose()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('discovers custom Claude history and routes the first plain terminal through later selections', async () => {
  const projects = join(root, 'custom', 'projects')
  await mkdir(projects, { recursive: true })
  expect(claudeProfileTranscriptDirs()).toContain(projects)
  const env: Record<string, string> = {}
  const first = withClaudeProfileTerminalEnv(env, { runtime: 'host' })
  const guest = withClaudeProfileTerminalEnv({}, { runtime: 'wsl', wslDistro: 'Ubuntu' })
  expect(guest).toEqual({
    ORCA_CLAUDE_PROFILE_POINTER: `~/.local/share/orca/claude-profiles/selected-wsl-${basename(root)}`
  })
  expect(accounts.current).toBeUndefined()
  const router = new ClaudeProfileRouter({
    dataRoot: root,
    env: {},
    userHome: root,
    getSettings: () => ({
      ...getDefaultSettings(root),
      agentStatusHooksEnabled: false,
      activeClaudeManagedAccountIdsByRuntime: { host: 'new', wsl: {} },
      claudeManagedAccounts: [
        {
          id: 'new',
          email: 'new@example.test',
          managedAuthPath: '',
          authMethod: 'subscription-oauth',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    }),
    runSetup: async () => ({ outcome: 'prepared', surfaces: {}, warnings: [] })
  })
  router.publish()
  const pointer = first.ORCA_CLAUDE_PROFILE_POINTER
  expect(await readFile(pointer, 'utf8')).toBe(join(root, 'claude-profiles', 'new', 'home'))
})

it.each(['loaded', 'loading'])(
  'releases a retained PTY lease through a vetoed quit while services are %s',
  async (phase) => {
    vi.useFakeTimers()
    const scan = Promise.withResolvers<boolean | undefined>()
    migration = createCodexSessionMigrationScheduler({
      isEligible: () => true,
      isQuitting: () => quitting,
      resolveSystemCodexHomePathOverride: () => undefined,
      startBackfill: async ({ retainPendingScanDates }) => scan.resolve(retainPendingScanDates),
      startIndexHeal: async () => {}
    })
    accounts.whenLoaded(({ migration }) => migration.beginLaunch('retained', false, new Date(), 1))
    const loading = accounts.load()
    if (phase === 'loaded') {
      await loading
    }
    quitting = true
    accounts.onPtyExit('retained', 2)
    quitting = false
    await loading
    migration.requestRun()
    expect(await scan.promise).toBe(false)
  }
)
