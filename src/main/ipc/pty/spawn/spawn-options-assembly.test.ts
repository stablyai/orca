import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { executePtySpawn } from './spawn-execute'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'

const realProvider = getLocalPtyProvider()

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
  setLocalPtyProvider(realProvider)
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

describe('Windows launch env in WSL terminals', () => {
  async function spawnInWsl(options: {
    launchAgent: 'goose' | 'claude'
    launchCommand: string
    requestedEnv: Record<string, string>
    hostEnv?: Record<string, string>
    launchConfig?: { agentArgs: string; agentEnv: Record<string, string> }
    beforeExecute?: () => void
  }) {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)
    let spawned: PtySpawnOptions | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: executePtySpawn reaches only spawn on this provider.
    const provider = {
      spawn: async (spawnOptions: PtySpawnOptions) => {
        spawned = spawnOptions
        return { id: 'pty-wsl-1', releaseUsersRecorded: true }
      }
    } as unknown as IPtyProvider
    setLocalPtyProvider(provider)
    const args = {
      cols: 80,
      rows: 24,
      launchAgent: options.launchAgent,
      env: options.requestedEnv,
      ...(options.launchConfig ? { launchConfig: options.launchConfig } : {})
    }
    const assembled = await assemble({
      args,
      env: { ...options.requestedEnv, ...options.hostEnv },
      launchCommand: options.launchCommand,
      codexRuntime: 'wsl',
      expectedWslDistro: 'Ubuntu'
    })
    options.beforeExecute?.()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: executePtySpawn reads only trustedTerminalHandleEnv from deps here.
    const deps = { trustedTerminalHandleEnv: new Set() } as unknown as PtyRuntimeControllerDeps
    const state = createRuntimePtySpawnState(deps, args)
    state.expectedWslDistro = 'Ubuntu'
    state.spawnOptions = assembled.spawnOptions
    state.applyTeamRules = assembled.applyTeamRules
    await executePtySpawn(state, { sessionId: undefined, paneKey: null }, async () => {})
    return { assembled, spawned: spawned! }
  }

  it('forwards only valid, allowed, requested variables to WSLENV with /u', async () => {
    vi.stubEnv('WSLENV', 'KEEP/p')
    let blocked = false
    setAgentFullAccessPolicy(() => blocked)

    const { assembled, spawned } = await spawnInWsl({
      launchAgent: 'goose',
      launchCommand: 'goose',
      requestedEnv: {
        GOOSE_MODE: 'auto',
        'X:HOST_SECRET': 'x',
        PATH: 'C:\\Windows',
        API_KEY: 'secret'
      },
      hostEnv: { HOST_SECRET: 'host-only' },
      beforeExecute: () => {
        blocked = true
      }
    })

    expect(spawned.env).toMatchObject({
      API_KEY: 'secret',
      HOST_SECRET: 'host-only',
      WSLENV: 'KEEP/p:API_KEY/u'
    })
    expect(spawned.env).not.toHaveProperty('GOOSE_MODE')
    expect(spawned.env).not.toBe(assembled.env)
    expect(assembled.env).not.toHaveProperty('WSLENV')
  })

  it('holds back Orca-added DISABLE_AUTOUPDATER for Claude in WSL', async () => {
    vi.stubEnv('WSLENV', '')

    const { spawned } = await spawnInWsl({
      launchAgent: 'claude',
      launchCommand: 'claude',
      requestedEnv: { DISABLE_AUTOUPDATER: '1', ANTHROPIC_API_KEY: 'k' },
      launchConfig: { agentArgs: '', agentEnv: { ANTHROPIC_API_KEY: 'k' } }
    })

    expect(spawned.env).toMatchObject({
      ANTHROPIC_API_KEY: 'k',
      WSLENV: 'ANTHROPIC_API_KEY/u'
    })
    expect(spawned.env).not.toHaveProperty('DISABLE_AUTOUPDATER')
  })

  it('forwards a user-set DISABLE_AUTOUPDATER for Claude in WSL', async () => {
    vi.stubEnv('WSLENV', '')

    const { spawned } = await spawnInWsl({
      launchAgent: 'claude',
      launchCommand: 'claude',
      requestedEnv: { DISABLE_AUTOUPDATER: '1', ANTHROPIC_API_KEY: 'k' },
      launchConfig: {
        agentArgs: '',
        agentEnv: { DISABLE_AUTOUPDATER: '1', ANTHROPIC_API_KEY: 'k' }
      }
    })

    expect(spawned.env).toMatchObject({
      DISABLE_AUTOUPDATER: '1',
      ANTHROPIC_API_KEY: 'k',
      WSLENV: 'DISABLE_AUTOUPDATER/u:ANTHROPIC_API_KEY/u'
    })
  })
})
