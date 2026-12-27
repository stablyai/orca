import { pinClaudeResume } from './claude-kept-resume'
import {
  continueKeptPane,
  keptPaneAccount
} from '../../../runtime/rpc/methods/accounts/kept-pane-account'
import { resumeAccountErrors } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV as sequence } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { checkProfile, checkRows } from './claude-resume-profile.test-fixture'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type {
  Batch,
  Pick
} from '../../../runtime/agent-session/installation/manual-switch-selection'
import { discoverWaitingPanes } from '../../../runtime/agent-session/installation/manual-switch-waiting-panes'
import { PaneStartStatuses } from '../../../runtime/terminal/surface/pane-start-statuses'
import { prepareSavedPtyResume } from './spawn-resume'
import { createDaemonPtyEnvironment } from '../../../daemon/pty-subprocess/spawn-environment'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAgentResumeStartupPlan } from '#shared/agent-launch/startup/tui-agent-resume-startup'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { createClaudeAccountRouting } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import * as routes from '../../../runtime/agent-session/launch/structured-agent-account-route'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { prepareRuntimePtySpawn } from '../runtime/spawn-preflight'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'

const assemble = (overrides: Partial<Parameters<typeof assemblePtySpawnLaunchOptions>[0]> = {}) =>
  assemblePtySpawnLaunchOptions({
    args: { cols: 80, rows: 24, launchAgent: 'claude' },
    env: {},
    envToDelete: [],
    launchCommand: 'claude --dangerously-skip-permissions',
    cwd: undefined,
    isDaemonHostSpawn: true,
    preAdoptedStablePane: false,
    isNewSession: true,
    codexRuntime: 'host',
    expectedWslDistro: null,
    requestedAgentTeamsPath: undefined,
    selectedCodexHomePath: null,
    shellOverride: undefined,
    paneKey: null,
    sessionId: undefined,
    spawnIntent: undefined,
    store: undefined,
    claudeAuth: null,
    ...overrides
  })

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

beforeEach(() => {
  // A root CI container may export these; the gate must be tested apart from the runner's env.
  vi.stubEnv('IS_SANDBOX', '')
  vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', '')
})

afterEach(() => {
  stubPlatform(originalPlatform)
  setAgentFullAccessPolicy(() => false)
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each([
  [FLOATING_TERMINAL_WORKTREE_ID, true, false],
  ['repo::/worktree', true, true],
  ['folder:/workspace', true, true],
  ['repo::/worktree', false, false]
])(
  'isolates shell history for %s with the setting %s: %s',
  async (worktreeId, setting, expected) => {
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, worktreeId },
      launchCommand: undefined,
      historyIsolationEnabled: setting
    })
    expect(spawnOptions.historyIsolationEnabled).toBe(expected)
  }
)

describe('a team that blocks full access', () => {
  it('starts no agent with it, even when the rule arrives while the launch is prepared', async () => {
    let blocked = false
    setAgentFullAccessPolicy(() => blocked)
    const launch = assemble()
    const goose = assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose',
      env: { GOOSE_MODE: 'auto', KEEP: '1' }
    })
    blocked = true
    expect((await launch).spawnOptions.command).toBe('claude')
    const { env, spawnOptions } = await goose
    expect(env).toMatchObject({ KEEP: '1' })
    expect(env).not.toHaveProperty('GOOSE_MODE')
    expect(spawnOptions.env).toBe(env)
  })

  it.each([
    ['auto', true],
    ['approve', false]
  ])('drops an inherited GOOSE_MODE=%s: %s', async (mode, dropped) => {
    vi.stubEnv('GOOSE_MODE', mode)
    setAgentFullAccessPolicy(() => true)
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose'
    })
    expect(spawnOptions.envToDelete?.includes('GOOSE_MODE')).toBe(dropped)
  })
})

it('keeps a saved Claude resume on the proven account across shell quoting and refuses a lost login before dispatch', async () => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE_)/.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
  const root = mkdtempSync(join(tmpdir(), 'orca kept & quoted-'))
  const accounts = createClaudeAccountRouting().install(root, () => {
    throw new Error('no chat')
  })
  try {
    const router = getClaudeProfileRouter()!
    const home = accounts.homeA.path
    const id = '00000000-0000-4000-8000-000000000786'
    const providerSession = {
      key: 'session_id' as const,
      id,
      transcriptPath: join(home, 'projects', 'workspace', `${id}.jsonl`)
    }
    for (const account of ['a', 'b']) {
      const folder = router.accountHome(account)
      mkdirSync(folder, { recursive: true })
      writeFileSync(
        claudeStateFile(folder),
        JSON.stringify({ oauthAccount: { emailAddress: `${account}@example.test` } })
      )
    }
    const pick = (by: 'person' | 'automatic', keep = false) => {
      accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
        host: 'b',
        wsl: {},
        hostPick: { id: 'b', by, ...(keep ? { keep: true as const } : {}) }
      }
    }
    const resume = async (
      shell: 'cmd' | 'powershell' | 'posix' = 'posix',
      platform: NodeJS.Platform = 'linux',
      forkParentSessionId?: string,
      paste = false,
      pane?: string
    ) => {
      const plan = buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession,
        cmdOverrides: {},
        platform,
        agentHostPlatform: originalPlatform,
        shell
      })!
      const shellOverride =
        platform === 'linux' ? '/bin/bash' : shell === 'posix' ? 'git-bash' : `${shell}.exe`
      const deps = makeRuntimePtySpawnTestDeps(shellOverride)
      deps.prepareClaudeAuth = async () => router.prepareLaunch()
      const ctx = createRuntimePtySpawnState(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'claude',
        command: paste ? undefined : plan.launchCommand,
        launchConfig: { ...plan.launchConfig, forkParentSessionId },
        env: plan.env,
        resumeProviderSession: providerSession,
        resumeOrigin: 'saved',
        shellOverride,
        ...(pane && { tabId: 'tab', leafId: id })
      })
      await prepareRuntimePtySpawn(ctx)
      stubPlatform(platform)
      try {
        const result = await assemble({
          args: ctx.args,
          launchCommand: ctx.launchCommand,
          env: ctx.env,
          claudeAuth: ctx.claudeAuth,
          shellOverride,
          gitBashAvailable: true
        })
        result.applyTeamRules(result.spawnOptions)
        return result
      } finally {
        stubPlatform(originalPlatform)
      }
    }
    pick('person', true)
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    vi.spyOn(routes, 'manualAccountMovesEnabled').mockImplementation(
      (provider) => provider === 'claude'
    )
    for (const shell of ['cmd', 'powershell', 'posix'] as const) {
      const { spawnOptions } = await resume(shell, 'win32')
      expect(spawnOptions.command).toContain(id)
      stubPlatform('win32')
      const child = createDaemonPtyEnvironment({ ...spawnOptions, sessionId: 'test' })
      stubPlatform(originalPlatform)
      expect(child.ORCA_CLAUDE_RESUME_HOME).toBe(home)
      expect(child.ORCA_CLAUDE_PROFILE_POINTER).toBe(router.pointerPath)
      expect(spawnOptions.command).toContain('ORCA_CLAUDE_RESUME_HOME')
      if (shell === 'cmd') {
        expect(spawnOptions.command).toContain('cmd.exe /d')
      }
      if (shell === 'powershell') {
        expect(spawnOptions.command).toContain('finally')
      }
      expect(spawnOptions.command).not.toContain(home)
    }
    if (originalPlatform === 'linux') {
      const { spawnOptions } = await resume()
      checkProfile(root, spawnOptions, home, accounts.homeB.path)
      const parent = id.replace('786', '781')
      const fork = await resume('posix', 'linux', parent)
      expect(fork.spawnOptions.command).toContain(parent)
      checkProfile(root, fork.spawnOptions, home, accounts.homeB.path)
      checkProfile(
        root,
        { ...spawnOptions, command: spawnOptions.command!.replace(id, parent) },
        home,
        accounts.homeB.path
      )
    }
    const auth = {
      configDir: home,
      envPatch: {},
      provenance: 'profile:a',
      validateResume: () => home
    }
    const cmd = {
      launchAgent: 'claude' as const,
      cols: 80,
      rows: 24,
      command:
        'claude --model "claude-opus-5-6[1m]" "C:\\Program Files (x86)\\José, R&D" "a^b" "a!b!" "say ""q"" & echo unexpected"'
    }
    pinClaudeResume(cmd, auth, 'cmd')
    expect(cmd.command).toContain(
      'claude "--model" "claude-opus-5-6[1m]" "C:\\Program Files (x86)\\José, R&D" "a^b" "a!b!" "say ""q"" & echo unexpected"'
    )
    for (const arg of ['say "q" & a | b > c', 'line\nbreak', '%PATH%', 'a\\"b']) {
      expect(() =>
        pinClaudeResume(
          { launchAgent: 'claude', cols: 80, rows: 24, command: `claude "${arg}"` },
          auth,
          'cmd'
        )
      ).toThrow('could not verify')
    }
    stubPlatform('linux')
    for (const shellOverride of ['tcsh', 'csh', 'unknown']) {
      expect(() =>
        pinClaudeResume(
          { launchAgent: 'claude', cols: 80, rows: 24, command: 'claude', shellOverride },
          auth,
          'posix'
        )
      ).toThrow('could not verify')
    }
    stubPlatform('win32')
    const sequenced = { [sequence]: 'claude --resume fork' }
    pinClaudeResume({ cols: 80, rows: 24, launchAgent: 'claude', env: sequenced }, auth, 'cmd')
    expect(sequenced[sequence]).toContain('Remove-Item -LiteralPath')
    stubPlatform(originalPlatform)
    if (originalPlatform === 'linux') {
      const child = await resume()
      const env = { ...child.spawnOptions.env, [sequence]: 'claude --resume fork' }
      const opts = {
        ...child.spawnOptions,
        env,
        shellOverride: '/bin/fish',
        command: 'claude --resume fork'
      }
      pinClaudeResume(opts, auth, 'posix')
      checkProfile(root, { ...opts, command: env[sequence] }, home, accounts.homeB.path)
      const fish = {
        ...child.spawnOptions,
        shellOverride: '/bin/fish',
        command: 'claude --resume fork'
      }
      pinClaudeResume(fish, auth, 'posix')
      expect(fish.command).toContain('set -e ORCA_CLAUDE_RESUME_HOME')
    }
    await checkRows(providerSession, home, router.systemDefaultHome())
    const original = providerSession.transcriptPath
    providerSession.transcriptPath = join(
      router.systemDefaultHome(),
      'projects',
      'test',
      `${id}.jsonl`
    )
    if (originalPlatform === 'linux') {
      checkProfile(root, (await resume()).spawnOptions, '', accounts.homeB.path)
    }
    providerSession.transcriptPath = original
    const cold = async () => {
      const paneKey = 'tab:leaf'
      const deps = makeRuntimePtySpawnTestDeps('/bin/bash')
      deps.runtime = new OrcaRuntimeService(undefined, undefined, {
        getAgentProviderSessionSnapshot: () => [
          {
            state: 'working',
            agentType: 'claude',
            providerSession,
            paneKey,
            connectionId: null,
            receivedAt: 1,
            stateStartedAt: 1,
            prompt: ''
          }
        ]
      })
      const ctx = createRuntimePtySpawnState(deps, { cols: 80, rows: 24, sessionId: 'gone' })
      const launch = await assemble({
        args: ctx.args,
        launchCommand: undefined,
        env: { CLAUDE_CONFIG_DIR: accounts.homeB.path }
      })
      ctx.spawnOptions = launch.spawnOptions
      ctx.applyTeamRules = launch.applyTeamRules
      const choose = await prepareSavedPtyResume(ctx, {
        sessionId: 'gone',
        paneKey,
        savedResumePaneKey: paneKey
      })
      await choose()
      ctx.applyTeamRules(ctx.spawnOptions)
      return ctx.spawnOptions.env?.CLAUDE_CONFIG_DIR
    }
    await expect(cold()).rejects.toThrow('Reopen it from History')
    await expect(resume('cmd', 'win32', undefined, true)).rejects.toThrow('Reopen it from History')
    expect((await resume('cmd', 'win32')).spawnOptions.command).toContain('ORCA_CLAUDE_RESUME_HOME')
    const second = accounts.savedAccount('b')!
    second.signedOutAt = 2
    providerSession.transcriptPath = original.replace(home, accounts.homeB.path)
    expect((await resume()).spawnOptions.env?.ORCA_CLAUDE_RESUME_HOME).toBeUndefined()
    providerSession.transcriptPath = original
    delete second.signedOutAt
    const previous = second.managedAuthPath
    second.managedAuthPath = home
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    second.managedAuthPath = previous
    const prepare = router.prepareAccount.bind(router)
    const midPick = vi.spyOn(router, 'prepareAccount').mockImplementationOnce(async (...args) => {
      accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
        host: 'a',
        wsl: {},
        hostPick: { id: 'a', by: 'person', keep: true }
      }
      return prepare(...args)
    })
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(home)
    midPick.mockRestore()
    pick('person', true)
    const start = await resume()
    pick('automatic')
    start.applyTeamRules(start.spawnOptions)
    expect(start.spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    pick('person')
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    pick('person', true)
    const saved = accounts.savedAccount('a')!
    saved.signedOutAt = 1
    await expect(resume()).rejects.toMatchObject({ reason: 'signed_out' })
    delete saved.signedOutAt
    writeFileSync(claudeStateFile(home), 'invalid')
    vi.stubEnv('ANTHROPIC_API_KEY', 'fixture')
    expect((await resume()).spawnOptions.env?.ORCA_CLAUDE_RESUME_HOME).toBeUndefined()
    vi.stubEnv('ANTHROPIC_API_KEY', undefined)
    await expect(resume()).rejects.toMatchObject({ reason: 'cannot_check' })
    writeFileSync(
      join(home, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_API_KEY: 'test' } })
    )
    expect((await resume()).spawnOptions.env?.ORCA_CLAUDE_RESUME_HOME).toBeUndefined()
    rmSync(join(home, 'settings.json'))
    accounts.removeAccount('a')
    await expect(cold()).rejects.toMatchObject({ reason: 'removed' })
    await expect(resume()).rejects.toMatchObject({ reason: 'removed' })
    // One press names this pane, this conversation and b; anything else by then starts nothing.
    const paneKey = `tab:${id}`
    const press = { worktreeId: 'w', paneKey, conversationId: id, sessionId: id }
    const started = vi.fn(async (): Promise<{ id: string } | null> => null)
    const running = new PaneStartStatuses(() => {})
    const refused = new PaneStartStatuses(() => {})
    refused.set(paneKey, { status: 'failed', reason: resumeAccountErrors.removed })
    const paneWith = (mainAgent?: object) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pane's row, saved record and start status are all these calls read.
      ({
        getAgentStatusRowsForPane: () => [
          { agentType: 'claude', providerSession, paneKey, stateStartedAt: 2, mainAgent }
        ],
        getAgentRowsForProviderSession: () => [],
        requireStore: () => ({
          getSettings: () => accounts.settings,
          getWorkspaceSession: () => ({
            sleepingAgentSessionsByPaneKey: { [paneKey]: { worktreeId: 'w', providerSession } }
          })
        }),
        parts: {
          records: { paneStarts: { startStatuses: mainAgent ? running : refused } },
          restoredPanes: { ensureRestoredPaneStarted: started }
        }
      }) as unknown as OrcaRuntimeService
    pick('automatic')
    await expect(
      continueKeptPane(paneWith(), { ...press, accountId: 'b' }, false)
    ).rejects.toThrow()
    await expect(
      continueKeptPane(paneWith(), { ...press, accountId: null }, false)
    ).rejects.toThrow()
    pick('person', true)
    await expect(
      continueKeptPane(paneWith(), { ...press, accountId: 'a' }, false)
    ).rejects.toThrow()
    expect(started).not.toHaveBeenCalled()
    // Move all counts it and starts it the ordinary way, though accepting ended Keep.
    const waiting: Batch = { rows: new Map() }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: discovery reads only these fields of the pick.
    discoverWaitingPanes({ runtime: paneWith(), provider: 'claude', route: 'b' } as Pick, waiting)
    const inspect = waiting.rows.get(`waiting:${paneKey}`)!
    expect(await inspect()).toMatchObject({ key: id, live: false })
    pick('person')
    const run = (await inspect(true))!.run!
    started.mockImplementationOnce(async () => {
      refused.clear(paneKey)
      return { id: 'moved' }
    })
    expect(await run()).toBeUndefined()
    // A start that fails for another reason, or never answers, has not moved it.
    refused.set(paneKey, { status: 'failed', reason: 'spawn failed' })
    started.mockRejectedValueOnce(new Error('spawn failed'))
    expect(await run()).toBe('unconfirmed')
    vi.useFakeTimers()
    started.mockReturnValueOnce(new Promise(() => {}))
    const stuck = run()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await stuck).toBe('unconfirmed')
    vi.useRealTimers()
    expect(started).toHaveBeenCalledTimes(3)
    started.mockClear()
    refused.set(paneKey, { status: 'failed', reason: resumeAccountErrors.removed })
    pick('person', true)
    const pinned = async () => {
      const { spawnOptions, applyTeamRules } = await resume(
        undefined,
        undefined,
        undefined,
        false,
        paneKey
      )
      expect(spawnOptions.env?.ORCA_CLAUDE_RESUME_HOME).toBe(accounts.homeB.path)
      pick('automatic')
      expect(() => applyTeamRules(spawnOptions)).toThrow('could not verify')
      return null
    }
    started.mockImplementationOnce(pinned)
    await continueKeptPane(paneWith(), { ...press, accountId: 'b' }, false)
    pick('person', true)
    // A gateway's 401 on b's own terminal is no sign-out of b.
    providerSession.transcriptPath = original.replace(home, accounts.homeB.path)
    const gateway401 = {
      outcome: 'failure',
      failure: { error: 'authentication_failed', message: 'API Error: 401 bad gateway' }
    }
    expect(await keptPaneAccount(paneWith(gateway401), paneKey)).toBeNull()
    // Named without its credentials, b is not back, so a refused terminal does not start by itself.
    stubPlatform('linux')
    expect(await keptPaneAccount(paneWith(), paneKey)).toBeNull()
    writeFileSync(join(accounts.homeB.path, '.credentials.json'), '{}')
    expect(await keptPaneAccount(paneWith(), paneKey)).toMatchObject({ state: 'signed_in' })
    stubPlatform(originalPlatform)
    providerSession.transcriptPath = original
    await expect(resume()).rejects.toMatchObject({ reason: 'removed' })
  } finally {
    accounts.uninstall()
    rmSync(root, { force: true, recursive: true })
  }
})
