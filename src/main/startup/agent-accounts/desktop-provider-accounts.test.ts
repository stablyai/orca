import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { createClaudeStructuredLaunchResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { ClaudeRuntimeAuthService } from '../../claude-accounts/runtime-auth-service'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  installClaudeProfileRouter,
  installClaudeWslProfileRouter,
  withClaudeProfileTerminalEnv
} from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import * as versions from '../../claude/cli-capabilities/claude-hook-event-versions'
import { syncClaudeCodeThemeConfigDirs } from '../../claude/theme-sync/claude-code-theme-sync'
import { claudeProfileTranscriptDirs } from '../../claude-usage/transcript-file-discovery'
import { createCodexSessionMigrationScheduler } from '../../codex/history/backfill/codex-session-migration-scheduler'
import { resolveHostSkillProviderRoots } from '../../skills/providers/skill-provider-runtime-roots'
import { Store } from '../../persistence/loading-store/store'
import { createDesktopProviderAccounts } from './desktop-provider-accounts'

vi.mock('../shell-environment/login-shell-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveLoginShellEnvironment: () => shell.promise
}))
vi.mock('../pty-startup/main-process-pty-startup', () => ({
  loadCodexPtyRecorder: async () => undefined
}))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile() {}, prepareProfile() {} })
}))
vi.mock('../../providers/accounts/desktop-provider-account-services', () => ({
  createDesktopProviderAccountServices: (store: Store) => ({
    migration,
    claudeRuntimeAuth: new ClaudeRuntimeAuthService(store),
    stopUsagePolicySync() {}
  })
}))

let migration: ReturnType<typeof createCodexSessionMigrationScheduler>
let shell: PromiseWithResolvers<NodeJS.ProcessEnv>
let root: string
let quitting = false
let accounts: ReturnType<typeof createDesktopProviderAccounts>
beforeEach(async () => {
  shell = Promise.withResolvers()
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
  shell.resolve({})
  accounts.dispose()
  installClaudeProfileRouter(undefined)
  installClaudeWslProfileRouter(undefined)
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('discovers login-shell and newly created profile history without starting account services', async () => {
  const login = join(root, 'login')
  const projects = join(login, 'projects')
  const transcripts = join(login, 'transcripts')
  const added = join(root, 'claude-profiles', 'later', 'home', 'projects')
  await mkdir(projects, { recursive: true })
  await mkdir(transcripts, { recursive: true })
  shell.resolve({ CLAUDE_CONFIG_DIR: login })
  await shell.promise
  expect(claudeProfileTranscriptDirs()).toEqual(expect.arrayContaining([projects, transcripts]))
  await mkdir(added, { recursive: true })
  expect(claudeProfileTranscriptDirs()).toContain(added)
  expect(accounts.current).toBeUndefined()
})

it('waits for the login-shell Claude skill root without loading accounts', async () => {
  const roots = resolveHostSkillProviderRoots(root, join(root, '.claude'))
  shell.resolve({ CLAUDE_CONFIG_DIR: join(root, 'login') })
  expect((await roots).claude).toBe(join(root, 'login', 'skills'))
  expect(accounts.current).toBeUndefined()
})

it('writes theme and settings only to the login-shell default before account load', async () => {
  using _version = vi.spyOn(versions, 'probeRecentClaudeCliVersion').mockResolvedValue('2.1.339')
  const login = join(root, 'login')
  const fallback = join(root, '.claude')
  for (const dir of [login, fallback]) {
    await mkdir(dir)
    await writeFile(join(dir, 'settings.json'), '{"theme":"light"}')
  }
  const theme = { name: 'Orca', base: 'dark', overrides: {} }
  const sync = syncClaudeCodeThemeConfigDirs({ enabled: true, theme }, root)
  shell.resolve({ CLAUDE_CONFIG_DIR: login })
  expect((await sync).replaced).toEqual([join(login, 'themes', 'orca.json')])
  expect(JSON.parse(await readFile(join(login, 'settings.json'), 'utf8'))).toEqual({
    theme: 'custom:orca'
  })
  expect(await readFile(join(fallback, 'settings.json'), 'utf8')).toBe('{"theme":"light"}')
  expect(accounts.current).toBeUndefined()
})

it('refuses a restored leaf whose transcript exists only under the previous login', async () => {
  const former = join(root, 'previous')
  const current = join(root, 'current')
  let transcriptHome = former
  const handle = claudeProviderHandle('saved', 'last-message')
  const record = agentSessionRecordFixture({
    sessionId: 'chat',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: former },
    providerHandleChain: [
      { linkId: 'link', handle, origin: 'created', mintedAtFence: 1, observedAt: 1 }
    ]
  })
  const launch = createClaudeStructuredLaunchResolver({
    store: { getRecord: () => record, pinLaunchDirectory: async () => record },
    resolveWorkspacePath: async () => root,
    resolveInheritedEnv: async () => ({}),
    resolveLaunchArgs: () => [],
    resolveCommand: () => ({ command: 'claude', prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account: 'system' }),
    hasTranscript: async ({ claudeConfigDir }) => claudeConfigDir === transcriptHome
  })
  const identity = {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    hostId: record.location.executionHostId,
    agent: 'claude' as const,
    providerHandle: handle
  }
  shell.resolve({ CLAUDE_CONFIG_DIR: current })
  expect(accounts.current).toBeUndefined()
  await expect(launch({ identity })).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
  transcriptHome = current
  await expect(launch({ identity })).resolves.toMatchObject({
    claudeConfigDir: current,
    resumesTranscript: true
  })
})

it('attributes receipts posted before and after host login capture to the same custom home', async () => {
  const { claudeRuntimeAuth } = await accounts.load()
  const limits = new RateLimitService()
  limits.setClaudeOAuthUsageEnabledResolver(() => true)
  limits.setClaudeAuthPreparationResolver((target) =>
    claudeRuntimeAuth.prepareForRateLimitFetch(target)
  )
  limits.start({ fetchImmediately: false })
  const configDir = join(root, 'login')
  const post = (percent: number) =>
    limits.ingestLiveClaudeRateLimits({
      configDir,
      fiveHour: { used_percentage: percent },
      sevenDay: null
    })
  try {
    post(34)
    expect((await limits.getState()).claude).toBeNull()
    shell.resolve({ CLAUDE_CONFIG_DIR: configDir })
    await claudeRuntimeAuth.prepareForRateLimitFetch({ runtime: 'host' })
    expect((await limits.getState()).claude?.session?.usedPercent).toBe(34)
    post(38)
    expect((await limits.getState()).claude?.session?.usedPercent).toBe(38)
  } finally {
    limits.stop()
  }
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

it.each([
  { phase: 'cold', start: 1, retained: false },
  { phase: 'cold', start: 3, retained: true },
  { phase: 'loading', start: 1, retained: false },
  { phase: 'loaded', start: 1, retained: false }
])(
  'reconciles retained launches with exits by sequence ($phase, start $start)',
  async ({ phase, start, retained }) => {
    vi.useFakeTimers()
    const scan = Promise.withResolvers<boolean | undefined>()
    migration = createCodexSessionMigrationScheduler({
      isEligible: () => true,
      isQuitting: () => quitting,
      resolveSystemCodexHomePathOverride: () => undefined,
      startBackfill: async ({ retainPendingScanDates }) => scan.resolve(retainPendingScanDates),
      startIndexHeal: async () => {}
    })
    accounts.whenLoaded(({ migration }) =>
      migration.beginLaunch('retained', false, new Date(), start)
    )
    if (phase === 'cold') {
      accounts.onPtyExit('retained', 2)
      expect(accounts.current).toBeUndefined()
      await accounts.load()
    } else {
      const loading = accounts.load()
      if (phase === 'loaded') {
        await loading
      }
      quitting = true
      accounts.onPtyExit('retained', 2)
      quitting = false
      await loading
    }
    migration.requestRun()
    expect(await scan.promise).toBe(retained)
  }
)
