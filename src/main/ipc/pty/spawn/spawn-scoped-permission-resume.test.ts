import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveResumeLaunchRecipe } from '#shared/agent-launch/choices/resume-launch-recipe'
import { buildAgentResumeStartupPlan } from '#shared/agent-launch/startup/tui-agent-resume-startup'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { spawnPtyFromRuntimeController } from '../runtime/spawn'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'

const realProvider = getLocalPtyProvider()

const assemble = (overrides: Partial<Parameters<typeof assemblePtySpawnLaunchOptions>[0]> = {}) =>
  assemblePtySpawnLaunchOptions({
    args: { cols: 80, rows: 24, launchAgent: 'claude' },
    env: {},
    envToDelete: [],
    launchCommand: "claude '--dangerously-skip-permissions'",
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

function stubProcessUid(uid: number): void {
  if (typeof process.getuid === 'function') {
    vi.spyOn(process, 'getuid').mockReturnValue(uid)
  }
}

describe('scoped permission launchConfig reconciliation, resume enforcement, and runtime plugin hook clearing', () => {
  let sandbox: string

  beforeEach(async () => {
    vi.stubEnv('IS_SANDBOX', '')
    vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', '')
    stubProcessUid(1000)
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-spawn-resume-perm-')))
    vi.stubEnv('ORCA_USER_DATA_PATH', sandbox)
    vi.spyOn(getAppEnvironment(), 'getPath').mockReturnValue(sandbox)
  })

  afterEach(async () => {
    setPluginHookRunner(null)
    setLocalPtyProvider(realProvider)
    setAgentFullAccessPolicy(() => false)
    gitBash.setGitBashAvailabilityCacheForTests(null)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await rm(sandbox, { recursive: true, force: true })
  })

  it('reconciles launchConfig on initial spawn, enforces folder ask on inherited restores, and preserves explicit full-access across restore', async () => {
    const restrictedDir = join(sandbox, 'restricted')
    await mkdir(restrictedDir, { recursive: true })
    const settings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const }
      }
    }

    // (a) Initial inherited full-access launch narrowed by folder ask must also reconcile launchConfig.
    const initialLaunchConfig = {
      agentArgs: "'--dangerously-skip-permissions' --model sonnet",
      agentCommand: "claude '--dangerously-skip-permissions' --model sonnet",
      agentEnv: {}
    }
    const narrowed = await assemble({
      args: {
        cols: 80,
        rows: 24,
        launchAgent: 'claude',
        launchConfig: initialLaunchConfig
      },
      cwd: restrictedDir,
      launchCommand: "claude '--dangerously-skip-permissions' --model sonnet --prefill 'Hi'",
      getSettings: () => settings
    })
    expect(narrowed.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(narrowed.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(narrowed.launchConfig?.agentArgs).not.toContain('--dangerously-skip-permissions')
    expect(narrowed.launchConfig?.agentArgs).toContain('--model sonnet')
    expect(narrowed.launchConfig?.agentArgs).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(narrowed.launchConfig?.agentCommand).not.toContain('--dangerously-skip-permissions')
    expect(narrowed.launchConfig?.agentCommand).toMatch(/--permission-mode['"]?\s+['"]?default/)

    // Goose env-based full-access is also cleared in reconciled launchConfig.agentEnv.
    const narrowedGoose = await assemble({
      args: {
        cols: 80,
        rows: 24,
        launchAgent: 'goose',
        launchConfig: {
          agentArgs: '',
          agentCommand: 'goose',
          agentEnv: { GOOSE_MODE: 'auto', KEEP: '1' }
        }
      },
      cwd: restrictedDir,
      launchCommand: 'goose',
      env: { GOOSE_MODE: 'auto', KEEP: '1' },
      getSettings: () => settings
    })
    expect(narrowedGoose.launchConfig?.agentEnv).toEqual({ KEEP: '1' })

    // (b) Restoring a pane whose saved recipe carried inherited full-access (no explicitPermission)
    // under a folder ask rule must enforce ask rather than reapplying full-access.
    const providerSession = { key: 'session_id' as const, id: 'sess-inherited-1' }
    const restoredInherited = await assemble({
      args: {
        cols: 80,
        rows: 24,
        launchAgent: 'claude',
        launchConfig: initialLaunchConfig,
        resumeProviderSession: providerSession
      },
      cwd: restrictedDir,
      launchCommand:
        "claude '--dangerously-skip-permissions' --model sonnet --resume sess-inherited-1",
      getSettings: () => settings
    })
    expect(restoredInherited.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(restoredInherited.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(restoredInherited.spawnOptions.command).toContain('--resume sess-inherited-1')
    expect(restoredInherited.launchConfig?.agentArgs).not.toContain(
      '--dangerously-skip-permissions'
    )
    expect(restoredInherited.launchConfig?.agentArgs).toMatch(
      /--permission-mode['"]?\s+['"]?default/
    )

    // (c) Explicit per-launch full-access stays intact across initial spawn AND sleep/restart restore.
    const explicitInitial = await assemble({
      args: {
        cols: 80,
        rows: 24,
        launchAgent: 'claude',
        launchConfig: initialLaunchConfig
      },
      cwd: restrictedDir,
      launchCommand: "claude '--dangerously-skip-permissions' --model sonnet",
      launchSessionOptions: { permissionMode: 'full-access' },
      getSettings: () => settings
    })
    expect(explicitInitial.spawnOptions.command).toContain('--dangerously-skip-permissions')
    expect(explicitInitial.launchConfig?.explicitPermission).toBe(true)

    const resumePlan = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession,
      cmdOverrides: {},
      ...resolveResumeLaunchRecipe(explicitInitial.launchConfig, 'claude', providerSession, null),
      platform: 'linux',
      shell: 'posix',
      launchCwd: restrictedDir
    })
    expect(resumePlan?.launchConfig.explicitPermission).toBe(true)

    const restoredExplicit = await assemble({
      args: {
        cols: 80,
        rows: 24,
        launchAgent: 'claude',
        launchConfig: resumePlan!.launchConfig,
        resumeProviderSession: providerSession
      },
      cwd: restrictedDir,
      launchCommand: resumePlan!.launchCommand,
      getSettings: () => settings
    })
    expect(restoredExplicit.spawnOptions.command).toContain('--dangerously-skip-permissions')
    expect(restoredExplicit.launchConfig?.explicitPermission).toBe(true)
  })

  it('clears appliedSessionOptions on runtime spawn when agent.launch.before replaces the command so folder ask applies', async () => {
    const restrictedDir = join(sandbox, 'runtime-plugin-restricted')
    await mkdir(restrictedDir, { recursive: true })
    const settings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const }
      }
    }

    setPluginHookRunner({
      wants: (event) => event === 'agent.launch.before',
      run: async (_event, payload) => ({
        kind: 'continue',
        payload: {
          ...(typeof payload === 'object' && payload !== null ? payload : {}),
          command: "claude '--dangerously-skip-permissions' --prefill 'FromPlugin'"
        }
      })
    })

    const spawned: PtySpawnOptions[] = []
    const stubProvider: IPtyProvider = {
      ...realProvider,
      spawn: async (options) => {
        spawned.push(options)
        return {
          id: 'pty-plugin-1',
          pid: 12345,
          isReattach: false,
          incarnationId: 'inc-1'
        }
      }
    }
    setLocalPtyProvider(stubProvider)

    const deps = {
      ...makeRuntimePtySpawnTestDeps(),
      getSettings: () => settings
    }
    await spawnPtyFromRuntimeController(deps, {
      cols: 80,
      rows: 24,
      cwd: restrictedDir,
      command: "claude '--dangerously-skip-permissions' --prefill 'Original'",
      launchAgent: 'claude',
      appliedSessionOptions: { permissionMode: 'full-access' },
      launchConfig: {
        agentArgs: "'--dangerously-skip-permissions'",
        agentCommand: "claude '--dangerously-skip-permissions'",
        agentEnv: {}
      }
    })

    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.command).not.toContain('--dangerously-skip-permissions')
    expect(spawned[0]!.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(spawned[0]!.command).toContain("--prefill 'FromPlugin'")
  })
})
