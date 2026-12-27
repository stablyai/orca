import { chmod, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { quoteStartupArg } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'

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

describe.skipIf(process.platform === 'win32')('Step launch verification in spawn assembly', () => {
  it('pins provider command, launchCommand, and agentCommand without mutating input', async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-step-assembly-')))
    try {
      const stepPath = path.join(dir, 'step')
      await writeFile(
        stepPath,
        "#!/bin/sh\n: <<'__M__'\nAI coding assistant\n~/.stepcode/config.toml\n__M__\n",
        'utf8'
      )
      await chmod(stepPath, 0o755)
      const env = { PATH: dir, HOME: dir }
      const launchConfig: SleepingAgentLaunchConfig = {
        agentCommand: 'step --model step-5',
        agentArgs: '',
        agentEnv: {}
      }
      const launch = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'step', launchConfig },
        env,
        launchCommand: "step -- 'hello world'",
        cwd: dir,
        agentCommand: launchConfig.agentCommand
      })
      const pinned = quoteStartupArg(stepPath, 'posix')
      expect(launch.spawnOptions.command).toBe(`${pinned} -- 'hello world'`)
      expect(launch.launchCommand).toBe(launch.spawnOptions.command)
      expect(launch.launchConfigAgentCommand).toBe(`${pinned} --model step-5`)
      expect(launch.stepLaunchVerified).toBe(true)
      expect(launchConfig.agentCommand).toBe('step --model step-5')

      const withSession = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'step', launchConfig },
        env,
        launchCommand: "step -- 'hello world'",
        cwd: dir,
        sessionId: 'caller-session'
      })
      expect(withSession.stepLaunchVerified).toBe(true)
      expect(withSession.spawnOptions.command).toBe(`${pinned} -- 'hello world'`)
      expect(withSession.spawnOptions.sessionId).toBe('caller-session')

      const skip = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'step', launchConfig },
        env,
        launchCommand: "step -- 'hello world'",
        cwd: dir,
        attachOnlyView: true
      })
      expect(skip.stepLaunchVerified).toBe(false)
      expect(skip.spawnOptions.command).toBe("step -- 'hello world'")

      const adopted = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'step', launchConfig },
        env,
        launchCommand: "step -- 'hello world'",
        cwd: dir,
        preAdoptedStablePane: true
      })
      expect(adopted.stepLaunchVerified).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('re-resolves a recorded pinned Step head whose target disappeared', async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-step-restore-')))
    try {
      const content =
        "#!/bin/sh\n: <<'__M__'\nAI coding assistant\n~/.stepcode/config.toml\n__M__\n"
      const versionA = path.join(root, 'version-a')
      const versionB = path.join(root, 'version-b')
      await mkdir(versionA)
      await mkdir(versionB)
      const stepA = path.join(versionA, 'step')
      const stepB = path.join(versionB, 'step')
      await writeFile(stepA, content, 'utf8')
      await writeFile(stepB, content, 'utf8')
      await chmod(stepA, 0o755)
      await chmod(stepB, 0o755)
      const current = path.join(root, 'current')
      await symlink(versionA, current, 'dir')
      const env = { PATH: [current, '/usr/bin', '/bin'].join(path.delimiter), HOME: root }
      const launchConfig: SleepingAgentLaunchConfig = {
        agentCommand: 'step --model step-5',
        agentArgs: '',
        agentEnv: {}
      }
      const first = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'step', launchConfig },
        env,
        launchCommand: "step --model step-5 -- 'hello world'",
        cwd: root
      })
      expect(first.stepLaunchVerified).toBe(true)
      expect(first.spawnOptions.command).toContain(quoteStartupArg(stepA, 'posix'))
      expect(first.launchConfigAgentCommand).toBe(
        `${quoteStartupArg(stepA, 'posix')} --model step-5`
      )

      await rm(versionA, { recursive: true, force: true })
      await unlink(current)
      await symlink(versionB, current, 'dir')
      const restored = await assemble({
        args: {
          cols: 80,
          rows: 24,
          launchAgent: 'step',
          launchConfig: { ...launchConfig, agentCommand: first.launchConfigAgentCommand }
        },
        env,
        launchCommand: first.spawnOptions.command,
        cwd: root
      })
      expect(restored.stepLaunchVerified).toBe(true)
      expect(restored.spawnOptions.command).toContain(quoteStartupArg(stepB, 'posix'))
      expect(restored.launchConfigAgentCommand).toBe(
        `${quoteStartupArg(stepB, 'posix')} --model step-5`
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
