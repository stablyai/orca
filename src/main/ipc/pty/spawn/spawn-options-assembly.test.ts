import { mkdtemp, readdir, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAgentDraftLaunchPlan } from '#shared/agent-launch/startup/tui-agent-startup'
import { createSequencedSetupAgentCommands } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { CMD_EXE_COMMAND_LINE_MAX_CHARS } from '../../../providers/shell-launch/windows/shell-args'
import { afterEach, assert, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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

const hooksOff = { ...getDefaultSettings('home'), agentStatusHooksEnabled: false }

async function draftFolder(name = 'Orca'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-draft-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const userData = join(root, name)
  vi.spyOn(getAppEnvironment(), 'getPath').mockReturnValue(userData)
  return userData
}

it.each(['posix', 'powershell', 'cmd'] as const)(
  'keeps the draft reader and user arguments in the %s agent call',
  async (shell) => {
    const platform = shell === 'posix' ? 'linux' : 'win32'
    stubPlatform(platform)
    const userData = await draftFolder(shell === 'powershell' ? "Orca's $data`" : "Orca's ^& data")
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
        getSettings: () => hooksOff
      })
      const command = setup
        ? spawnOptions.env?.ORCA_SEQUENCED_STARTUP_COMMAND
        : spawnOptions.command
      if (setup) {
        expect(spawnOptions.command).toBe(setup.startupCommand)
      }
      expect(command).toContain('demo')
      expect(command).not.toContain('one\ntwo')
      expect(command?.match(/--extension/g) ?? []).toHaveLength(
        shell === 'posix' && agent === 'omp' && args === '--model demo' ? 2 : 1
      )
      const path = join(userData, 'pi-terminal-draft', `${agent}-prefill.ts`)
      if (shell === 'powershell') {
        expect(command).toContain(`'${path.replaceAll("'", "''")}'`)
      } else if (shell === 'cmd') {
        expect(command).toContain(`"${path}"`)
      } else {
        expect(command).toContain(join('^& data', 'pi-terminal-draft', `${agent}-prefill.ts`))
      }
    }
  }
)

async function launchPi(launchCommand: string, shellOverride?: string) {
  const { spawnOptions } = await assemble({
    args: { cols: 80, rows: 24, launchAgent: 'pi' },
    launchCommand,
    env: { ORCA_PI_PREFILL: 'draft' },
    shellOverride,
    getSettings: () => hooksOff
  })
  return spawnOptions.command
}

it('leaves an unsupported command alone without writing a reader', async () => {
  const folder = await draftFolder()
  expect(await launchPi('env FOO=bar pi')).toBe('env FOO=bar pi')
  await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('skips the reader when its argument would exceed the cmd limit', async () => {
  stubPlatform('win32')
  const folder = await draftFolder()
  const command = 'pi --model '.padEnd(CMD_EXE_COMMAND_LINE_MAX_CHARS, 'x')
  expect(await launchPi(command, 'cmd.exe')).toBe(command)
  await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('leaves an unchanged reader on disk across launches', async () => {
  const path = join(await draftFolder(), 'pi-terminal-draft', 'pi-prefill.ts')
  await launchPi('pi')
  await utimes(path, 1, 1)
  await launchPi('pi')
  expect((await stat(path)).mtimeMs).toBe(1000)
})
