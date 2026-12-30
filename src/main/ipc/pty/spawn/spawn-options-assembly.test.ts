import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAgentDraftLaunchPlan } from '#shared/agent-launch/startup/tui-agent-startup'
import { inlineAgentDraftFitsPlatform } from '#shared/agent-launch/startup/agent-draft-platform-limit'
import { createSequencedSetupAgentCommands } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { getAppEnvironment, setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import * as piExtFile from '../../../pi/rpc/launch/pi-extension-file'
import { CMD_EXE_COMMAND_LINE_MAX_CHARS } from '../../../providers/shell-launch/windows/shell-args'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import * as piDraft from './pi-draft-extension'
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

it.each(['posix', 'powershell', 'cmd'] as const)(
  'keeps the draft reader and user arguments in the %s agent call',
  async (shell) => {
    const platform = shell === 'posix' ? 'linux' : 'win32'
    stubPlatform(platform)
    const root = await mkdtemp(join(tmpdir(), 'orca-draft-quote-'))
    const userData = join(root, shell === 'powershell' ? "Orca's $data`" : "Orca's ^& data")
    const prev = getAppEnvironment()
    setAppEnvironment({
      ...prev,
      getPath: (name) => (name === 'userData' ? userData : prev.getPath(name))
    })
    const settings = { ...getDefaultSettings('home'), agentStatusHooksEnabled: false }
    try {
      for (const [agent, args] of [
        ['pi', '--model demo'],
        ['omp', '--custom demo'],
        ['omp', '--model demo']
      ] as const) {
        const plan = buildAgentDraftLaunchPlan({
          agent,
          platform,
          shell,
          draft: 'one\ntwo',
          cmdOverrides: {},
          agentArgs: args
        })
        assert(plan)
        const setup =
          shell === 'posix' &&
          createSequencedSetupAgentCommands({
            runnerScriptPath: '/setup.sh',
            startupCommand: plan.launchCommand,
            platform: 'posix'
          })
        const { spawnOptions } = await assemble({
          args: { cols: 80, rows: 24, launchAgent: agent },
          launchCommand: setup ? setup.startupCommand : plan.launchCommand,
          env: { ...plan.env, ...(setup && setup.startupEnv) },
          shellOverride: shell === 'cmd' ? 'cmd.exe' : undefined,
          getSettings: () => settings
        })
        const command = setup
          ? spawnOptions.env?.ORCA_SEQUENCED_STARTUP_COMMAND
          : spawnOptions.command
        const readerPath = join(userData, 'pi-terminal-draft', `${agent}-prefill.ts`)
        if (setup) {
          expect(spawnOptions.command).toBe(setup.startupCommand)
        }
        expect(command).toContain('demo')
        expect(command).not.toContain('one\ntwo')
        expect(command?.match(/--extension/g) ?? []).toHaveLength(
          shell === 'posix' && agent === 'omp' && args === '--model demo' ? 2 : 1
        )
        if (shell === 'powershell') {
          expect(command).toContain(`'${readerPath.replaceAll("'", "''")}'`)
        } else if (shell === 'cmd') {
          expect(command).toContain(`"${readerPath}"`)
        } else {
          expect(command).toContain(`^& data/pi-terminal-draft/${agent}-prefill.ts`)
        }
      }
    } finally {
      setAppEnvironment(prev)
      await rm(root, { recursive: true, force: true })
    }
  }
)

describe('Pi and OMP hooks-off draft reader fixes', () => {
  const hooksOff = { ...getDefaultSettings('home'), agentStatusHooksEnabled: false }

  async function withIsolatedUserData<T>(run: (userData: string) => Promise<T>): Promise<T> {
    const userData = await mkdtemp(join(tmpdir(), 'orca-draft-test-'))
    const prev = getAppEnvironment()
    setAppEnvironment({
      ...prev,
      getPath: (name) => (name === 'userData' ? userData : prev.getPath(name))
    })
    try {
      return await run(userData)
    } finally {
      setAppEnvironment(prev)
      await rm(userData, { recursive: true, force: true })
    }
  }

  it('uses its own folder without sweeping stale MCP launch JSON files', async () => {
    await withIsolatedUserData(async (userData) => {
      const mcpDir = join(userData, 'mcp-terminal-launch')
      await mkdir(mcpDir, { recursive: true })
      const staleJson = join(mcpDir, 'stale-config.json')
      await writeFile(staleJson, '{}\n')
      const past = new Date(Date.now() - 60_000)
      await utimes(staleJson, past, past)

      const { spawnOptions } = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'pi' },
        launchCommand: 'pi',
        env: { ORCA_PI_PREFILL: 'draft text' },
        getSettings: () => hooksOff
      })

      const readerPath = join(userData, 'pi-terminal-draft', 'pi-prefill.ts')
      expect(spawnOptions.command).toContain(readerPath)
      expect(await readdir(mcpDir)).toEqual(['stale-config.json'])
    })
  })

  it('writes nothing for unsupported commands and reuses or coalesces identical readers', async () => {
    await withIsolatedUserData(async (userData) => {
      for (const launchCommand of ['env FOO=bar pi', 'node /opt/pi/cli.js', 'custom-launcher']) {
        const { spawnOptions } = await assemble({
          args: { cols: 80, rows: 24, launchAgent: 'pi' },
          launchCommand,
          env: { ORCA_PI_PREFILL: 'draft text' },
          getSettings: () => hooksOff
        })
        expect(spawnOptions.command).toBe(launchCommand)
      }
      expect(await readdir(userData)).toEqual([])

      const writeSpy = vi.spyOn(piExtFile, 'writePiExtensionFile')
      const [first, second] = await Promise.all([
        assemble({
          args: { cols: 80, rows: 24, launchAgent: 'pi' },
          launchCommand: 'pi',
          env: { ORCA_PI_PREFILL: 'first' },
          getSettings: () => hooksOff
        }),
        assemble({
          args: { cols: 80, rows: 24, launchAgent: 'pi' },
          launchCommand: 'pi',
          env: { ORCA_PI_PREFILL: 'second' },
          getSettings: () => hooksOff
        })
      ])
      expect(writeSpy).toHaveBeenCalledTimes(1)
      const readerPath = join(userData, 'pi-terminal-draft', 'pi-prefill.ts')
      expect(first.spawnOptions.command).toContain(readerPath)
      expect(second.spawnOptions.command).toContain(readerPath)

      const past = new Date(1_700_000_000_000)
      await utimes(readerPath, past, past)
      const before = await stat(readerPath)
      for (let i = 0; i < 10; i++) {
        await assemble({
          args: { cols: 80, rows: 24, launchAgent: 'pi' },
          launchCommand: 'pi',
          env: { ORCA_PI_PREFILL: `draft ${i}` },
          getSettings: () => hooksOff
        })
      }
      const after = await stat(readerPath)
      expect(after.mtimeMs).toBe(before.mtimeMs)
      expect(after.ino).toBe(before.ino)

      await rm(readerPath)
      await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'pi' },
        launchCommand: 'pi',
        env: { ORCA_PI_PREFILL: 'after delete' },
        getSettings: () => hooksOff
      })
      expect((await stat(readerPath)).isFile()).toBe(true)
    })
  })

  it('leaves cmd launches at the existing limit and Windows launches at the draft budget unchanged without writing', async () => {
    await withIsolatedUserData(async (userData) => {
      stubPlatform('win32')
      const longCmdPlan = buildAgentDraftLaunchPlan({
        agent: 'pi',
        platform: 'win32',
        shell: 'cmd',
        draft: 'short',
        cmdOverrides: {},
        agentArgs: `--model ${'x'.repeat(8100)}`
      })
      assert(longCmdPlan)
      expect(longCmdPlan.launchCommand.length).toBeLessThanOrEqual(CMD_EXE_COMMAND_LINE_MAX_CHARS)

      const cmdResult = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'pi' },
        launchCommand: longCmdPlan.launchCommand,
        env: { ...longCmdPlan.env },
        shellOverride: 'cmd.exe',
        getSettings: () => hooksOff
      })
      expect(cmdResult.spawnOptions.command).toBe(longCmdPlan.launchCommand)

      for (const [agent, key] of [
        ['pi', 'ORCA_PI_PREFILL'],
        ['omp', 'ORCA_OMP_PREFILL']
      ] as const) {
        const basePlan = buildAgentDraftLaunchPlan({
          agent,
          platform: 'win32',
          shell: 'powershell',
          draft: 'a',
          cmdOverrides: {}
        })
        assert(basePlan)
        const exactDraft = 'd'.repeat(24_000 - basePlan.launchCommand.length - key.length)
        const budgetedPlan = buildAgentDraftLaunchPlan({
          agent,
          platform: 'win32',
          shell: 'powershell',
          draft: exactDraft,
          cmdOverrides: {}
        })
        assert(budgetedPlan)
        expect(
          inlineAgentDraftFitsPlatform({
            command: budgetedPlan.launchCommand,
            env: budgetedPlan.env,
            platform: 'win32'
          })
        ).toBe(true)

        const budgetResult = await assemble({
          args: { cols: 80, rows: 24, launchAgent: agent },
          launchCommand: budgetedPlan.launchCommand,
          env: { ...budgetedPlan.env },
          getSettings: () => hooksOff
        })
        expect(budgetResult.spawnOptions.command).toBe(budgetedPlan.launchCommand)
      }
      expect(await readdir(userData)).toEqual([])

      const smallPlan = buildAgentDraftLaunchPlan({
        agent: 'pi',
        platform: 'win32',
        shell: 'powershell',
        draft: 'a',
        cmdOverrides: {}
      })
      assert(smallPlan)
      const withUnrelatedHostEnv = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'pi' },
        launchCommand: smallPlan.launchCommand,
        env: { ...smallPlan.env, UNRELATED_HOST_VAR: 'z'.repeat(30_000) },
        getSettings: () => hooksOff
      })
      expect(withUnrelatedHostEnv.spawnOptions.command).toContain('--extension')
    })
  })

  it('skips withPiDraftExtension on spawns without a draft variable', async () => {
    const spy = vi.spyOn(piDraft, 'withPiDraftExtension')
    await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'pi' },
      launchCommand: 'pi',
      env: {},
      getSettings: () => hooksOff
    })
    expect(spy).not.toHaveBeenCalled()
  })

  it('translates the draft reader path for WSL and forwards the matched draft variable', async () => {
    stubPlatform('win32')
    const prev = getAppEnvironment()
    setAppEnvironment({
      ...prev,
      getPath: (name) => (name === 'userData' ? 'C:\\Users\\demo\\Orca' : prev.getPath(name))
    })
    vi.spyOn(piExtFile, 'writePiExtensionFile').mockResolvedValue(
      'C:\\Users\\demo\\Orca/pi-terminal-draft/pi-prefill.ts'
    )
    try {
      const { spawnOptions, env } = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'pi' },
        launchCommand: 'pi',
        env: { ORCA_PI_PREFILL: 'wsl draft' },
        codexRuntime: 'wsl',
        expectedWslDistro: 'Ubuntu',
        getSettings: () => hooksOff
      })
      expect(spawnOptions.command).toContain(
        '/mnt/c/Users/demo/Orca/pi-terminal-draft/pi-prefill.ts'
      )
      expect(env?.WSLENV).toContain('ORCA_PI_PREFILL/u')
    } finally {
      setAppEnvironment(prev)
    }
  })
})
