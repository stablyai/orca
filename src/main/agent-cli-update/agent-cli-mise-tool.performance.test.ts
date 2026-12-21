import type * as ProcessHost from '@orca/process-host'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcess, resolveCliCommandAsync, launchEnv } = vi.hoisted(() => {
  const launchEnv: Record<string, string> = { PATH: '' }
  return {
    runProcess: vi.fn(),
    resolveCliCommandAsync: vi.fn(),
    launchEnv
  }
})

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess
}))
vi.mock('../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync
}))
vi.mock('../runtime/agent-session/launch/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: async () => launchEnv
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(tmpdir(), 'orca-profile')
}))
vi.mock('../acp/launch/acp-launch-registry', () => ({ acpLaunchSpecFor: () => null }))
vi.mock('./agent-cli-system-package', () => ({ systemPackageFor: async () => null }))

import { findOwnAgentCli } from './agent-cli-own-install'
import { latestReleaseFor } from './agent-cli-update-plan'

// Guards STA-29748 (introduced by #71563): concurrent checks across shimmed mise agents must share
// one `mise ls --json` inventory, remember confirmed misses (e.g. asdf), and avoid re-spawning
// `mise which` on warm re-opens.
describe.skipIf(process.platform === 'win32')('mise CLI update discovery perf contract', () => {
  const AGENTS = [
    { agent: 'codex', tool: 'npm:@openai/codex', version: '0.177.3', latest: '0.177.4' },
    { agent: 'claude', tool: 'npm:@anthropic-ai/claude-code', version: '2.1.10', latest: '2.1.11' },
    { agent: 'opencode', tool: 'npm:@opencode/cli', version: '2.0.1', latest: '2.0.2' },
    { agent: 'kilo', tool: 'npm:@kilocode/cli', version: '1.0.0', latest: '1.0.1' }
  ] as const

  let dir: string
  let miseBin: string
  let shims: Map<string, string>
  let targets: Map<string, string>
  let lsPayload: string
  let outdatedPayload: Record<string, { current: string; latest: string }>

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-17T00:00:00Z'))
    runProcess.mockReset()
    resolveCliCommandAsync.mockReset()

    dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-mise-perf-')))
    launchEnv.HOME = dir
    const confDir = join(dir, '.config/mise/conf.d')
    await mkdir(confDir, { recursive: true })
    await writeFile(join(confDir, 'agents.toml'), '[tools]\n"npm:@openai/codex" = "latest"\n')
    miseBin = join(dir, 'bin/mise')
    await mkdir(dirname(miseBin), { recursive: true })
    await writeFile(miseBin, '#!/bin/sh\n', { mode: 0o755 })

    shims = new Map()
    targets = new Map()
    const inventory: Record<
      string,
      { version: string; requested_version: string; install_path: string; active: boolean }[]
    > = {}
    outdatedPayload = {}

    for (const { agent, tool, version, latest } of AGENTS) {
      const installDir = join(dir, 'installs', tool.replace(/[^a-z0-9]+/gi, '-'), version)
      const bin = join(installDir, 'node_modules/.bin', agent)
      const shim = join(dir, 'shims', agent)
      await mkdir(dirname(bin), { recursive: true })
      await mkdir(dirname(shim), { recursive: true })
      await writeFile(bin, '')
      await symlink(miseBin, shim)
      shims.set(agent, shim)
      targets.set(agent, bin)
      inventory[tool] = [
        { version, requested_version: 'latest', install_path: installDir, active: true }
      ]
      outdatedPayload[tool] = { current: version, latest }
    }

    // Extra unrelated tools in the user's mise inventory to ensure lookups do not re-list per agent.
    for (let i = 0; i < 16; i += 1) {
      const installDir = join(dir, 'installs', `tool-${i}`, '1.0.0')
      await mkdir(installDir, { recursive: true })
      inventory[`tool-${i}`] = [
        { version: '1.0.0', requested_version: '1.0.0', install_path: installDir, active: true }
      ]
    }
    lsPayload = JSON.stringify(inventory)

    resolveCliCommandAsync.mockImplementation(async (command: string) => {
      if (command === 'mise') {
        return miseBin
      }
      return shims.get(command) ?? command
    })

    runProcess.mockImplementation(async ({ args }: { args: string[] }) => {
      const subcommand = args[0]
      if (subcommand === 'which') {
        const target = targets.get(args[1] ?? '')
        return target
          ? { code: 0, stdout: `${target}\n`, stderr: '', timedOut: false }
          : { code: 1, stdout: '', stderr: 'not a mise bin', timedOut: false }
      }
      if (subcommand === 'ls') {
        return { code: 0, stdout: lsPayload, stderr: '', timedOut: false }
      }
      if (subcommand === 'outdated') {
        const jsonIdx = args.indexOf('--json')
        const requested = jsonIdx !== -1 ? args.slice(jsonIdx + 1) : []
        const subset: Record<string, { current: string; latest: string }> = {}
        for (const name of requested) {
          if (outdatedPayload[name]) {
            subset[name] = outdatedPayload[name]
          }
        }
        return { code: 0, stdout: JSON.stringify(subset), stderr: '', timedOut: false }
      }
      return { code: 1, stdout: '', stderr: '', timedOut: false }
    })
  })

  afterEach(async () => {
    delete launchEnv.HOME
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true })
  })

  const subcommandCount = (subcommand: string): number =>
    runProcess.mock.calls.filter(([input]) => input.args[0] === subcommand).length

  it('shares one mise ls inventory across shimmed agents and caches mise which across warm checks', async () => {
    // Cold concurrent check across 4 shimmed mise agents.
    const found = await Promise.all(AGENTS.map(({ agent }) => findOwnAgentCli(agent, {})))
    expect(found.every((cli) => cli !== null)).toBe(true)

    const releases = await Promise.all(
      AGENTS.map(({ agent, version }, index) => latestReleaseFor(agent, found[index]!, version))
    )
    expect(releases).toEqual(AGENTS.map((a) => a.latest))

    expect(subcommandCount('which')).toBe(4)
    expect(subcommandCount('ls')).toBe(1)
    expect(subcommandCount('outdated')).toBe(4)

    // Warm re-open 15 seconds later: 0 additional mise subprocesses.
    vi.advanceTimersByTime(15_000)
    const warm = await Promise.all(AGENTS.map(({ agent }) => findOwnAgentCli(agent, {})))
    const warmReleases = await Promise.all(
      AGENTS.map(({ agent, version }, index) => latestReleaseFor(agent, warm[index]!, version))
    )
    expect(warmReleases).toEqual(AGENTS.map((a) => a.latest))

    expect(subcommandCount('which')).toBe(4)
    expect(subcommandCount('ls')).toBe(1)
    expect(subcommandCount('outdated')).toBe(4)

    // After 60s owner TTL expiry: 4 shims re-checked, still only 1 shared `mise ls --json`, 0 extra `mise outdated` (1h TTL).
    vi.advanceTimersByTime(60_000)
    await Promise.all(AGENTS.map(({ agent }) => findOwnAgentCli(agent, {})))
    expect(subcommandCount('which')).toBe(8)
    expect(subcommandCount('ls')).toBe(2)
    expect(subcommandCount('outdated')).toBe(4)
  })

  it('remembers confirmed inventory misses across multiple unowned asdf-layout CLIs', async () => {
    const goose = join(dir, 'asdf/installs/goose/1.0.0/bin/goose')
    const hermes = join(dir, 'asdf/installs/hermes/1.0.0/bin/hermes')
    for (const file of [goose, hermes]) {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, '')
    }
    shims.set('goose', goose)
    shims.set('hermes', hermes)

    // Sequential cold checks record both misses without erasing each other.
    expect((await findOwnAgentCli('goose', {}))?.managedPackage).toBeUndefined()
    expect((await findOwnAgentCli('hermes', {}))?.managedPackage).toBeUndefined()
    const afterFirstRound = subcommandCount('ls')
    expect(afterFirstRound).toBe(2)

    // Repeated warm checks within 60s must stay flat (0 additional `mise ls` spawns).
    for (let round = 0; round < 3; round += 1) {
      vi.advanceTimersByTime(10_000)
      expect((await findOwnAgentCli('goose', {}))?.managedPackage).toBeUndefined()
      expect((await findOwnAgentCli('hermes', {}))?.managedPackage).toBeUndefined()
    }
    expect(subcommandCount('ls')).toBe(afterFirstRound)
  })

  it('throws on a mise which timeout and recovers immediately on the next check', async () => {
    const normal = runProcess.getMockImplementation()
    runProcess.mockResolvedValueOnce({ code: null, stdout: '', stderr: '', timedOut: true })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(findOwnAgentCli('codex', {})).rejects.toThrow(/mise which did not answer/)
      // Immediately retry without advancing timers: mise has recovered and resolves cleanly.
      runProcess.mockImplementation(normal!)
      const recovered = await findOwnAgentCli('codex', {})
      expect(recovered?.realPath).toBe(targets.get('codex'))
      expect(recovered?.managedPackage?.installedVersion).toBe('0.177.3')
    } finally {
      warn.mockRestore()
    }
  })
})
