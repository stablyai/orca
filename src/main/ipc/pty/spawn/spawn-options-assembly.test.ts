import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildCustomCliStartupPlan } from '#shared/agent-launch/custom-cli-agents'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { createClaudeAccountRouting } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { assemblePtyIpcSpawnEnv } from '../ipc/spawn-env'
import { buildPtyIpcSpawnOptions } from '../ipc/spawn-options'
import { preparePtyIpcSpawnPreflight } from '../ipc/spawn-preflight'
import { createPtyIpcSpawnState } from '../ipc/spawn-state'
import { buildRuntimePtySpawnOptions } from '../runtime/spawn-options'
import { prepareRuntimePtySpawn } from '../runtime/spawn-preflight'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { createNodeServiceEnvironment } from '../../../backend/node-service-environment'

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
  // buildPtyIpcSpawnOptions resolves app paths for env deletions; tests run outside app startup.
  setAppEnvironment(
    createNodeServiceEnvironment({
      getPath: () => tmpdir(),
      getAppPath: () => tmpdir(),
      getVersion: () => '0',
      isPackaged: () => false
    }).environment
  )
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

it('keeps a custom CLI agent’s Claude folder over the selected account on both PTY paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-pty-'))
  const accounts = createClaudeAccountRouting().install(root, vi.fn())
  onTestFinished(() => {
    accounts.uninstall()
    rmSync(root, { recursive: true, force: true })
  })
  const personal = `${join(root, 'Claude Personal')}${sep}`
  const plan = buildCustomCliStartupPlan(
    {
      id: 'personal',
      name: 'Claude Personal',
      command: 'claude',
      args: [],
      env: { CLAUDE_CONFIG_DIR: personal }
    },
    { platform: process.platform }
  )
  const deps = {
    ...makeRuntimePtySpawnTestDeps(),
    getSettings: undefined,
    prepareClaudeAuth: () => getClaudeProfileRouter()!.prepareLaunch(),
    transitionSpawnHiddenRendererPtyDeliveryState: () => {},
    syncPtyBackgroundedDelivery: () => {},
    stopReplacedPty: async () => {}
  }
  const args = { cols: 80, rows: 24, command: plan.launchCommand, env: plan.env }
  const inherited = createRuntimePtySpawnState(deps, { ...args })
  await prepareRuntimePtySpawn(inherited)
  expect(inherited.env?.CLAUDE_CONFIG_DIR).toBe(join(root, 'claude-profiles', 'a', 'home'))

  const ipc = createPtyIpcSpawnState(deps, { ...args, launchConfig: plan.launchConfig })
  const runtime = createRuntimePtySpawnState(deps, {
    ...args,
    launchConfig: plan.launchConfig,
    env: { ...inherited.env, ORCA_CLAUDE_USER_CONFIG_DIR: personal },
    envToDelete: ['CLAUDE_CONFIG_DIR']
  })
  onTestFinished(() => {
    ipc.finishTerminalInstall()
    runtime.finishTerminalInstall()
  })
  await preparePtyIpcSpawnPreflight(ipc)
  await assemblePtyIpcSpawnEnv(ipc)
  await buildPtyIpcSpawnOptions(ipc, () => {})
  await prepareRuntimePtySpawn(runtime)
  await buildRuntimePtySpawnOptions(runtime)
  for (const { spawnOptions } of [ipc, runtime]) {
    expect(spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(personal)
    expect(spawnOptions.env?.ORCA_CLAUDE_INJECTED_CONFIG_DIR).toBeUndefined()
    expect(spawnOptions.env?.ORCA_CLAUDE_PROFILE_POINTER).toBeUndefined()
    expect(spawnOptions.env?.ORCA_CLAUDE_USER_CONFIG_DIR).toBeUndefined()
  }
})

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
