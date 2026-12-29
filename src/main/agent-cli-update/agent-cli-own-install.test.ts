import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { runAgentCliUpdater } from './agent-cli-updater-process'
import { REAL_VOLTA_CMD } from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

const { fetchMock, resolveCliCommandAsync, launchEnv, versions, install } = vi.hoisted(() => {
  const launchEnv: Record<string, string> = { PATH: '' }
  return {
    fetchMock: vi.fn(),
    resolveCliCommandAsync: vi.fn(),
    launchEnv,
    versions: new Map<string, string>(),
    install: vi.fn()
  }
})

vi.mock('../shell-environment/login-shell-environment', () => ({
  captureLoginShellEnvironment: async () => ({ status: 'captured', env: launchEnv }),
  loginShellEnvironmentRevision: () => 1
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: fetchMock }) }))

vi.mock('../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync
}))
vi.mock('../runtime/agent-session/launch/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: async () => ({ ...launchEnv })
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(launchEnv.HOME ?? tmpdir(), 'orca-profile')
}))
vi.mock('../agent-acp/acp-launch-registry', () => ({ acpLaunchSpecFor: () => null }))
// The host's package managers are not part of these cases.
vi.mock('./agent-cli-system-package', () => ({
  systemPackageFor: async () => null,
  invalidateSystemPackages: () => {}
}))

vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveAgentCliPolicy: () => 'member',
  captureAgentCliPolicy: () => 1,
  getActivePolicyRefreshState: () => undefined,
  getActiveTeamCapabilities: () => undefined,
  isActiveManagedAuthBlocked: () => false,
  onTeamCapabilitiesInvalidated: () => () => {}
}))
vi.mock('../agent-launch/preflight/agent-cli-version-probe', () => ({
  readAgentCliVersion: async (
    { program }: { program: string },
    parse: (text: string) => string | null
  ) => ({
    version: parse(`${versions.get(program) ?? ''}\n`)
  })
}))
vi.mock('./agent-cli-updater-process', () => ({ runAgentCliUpdater: install }))

import { createAgentCliAutoUpdate } from './agent-cli-auto-update'
import { invalidateAgentCliReleaseCache } from './agent-cli-latest-release'
import { directAutoOffer } from './agent-cli-auto-update-offer'
import { checkThroughGate } from './agent-cli-update-gate'
import { installedVersion } from './agent-cli-installed-version'
import { directAutoInstall } from './agent-cli-auto-update-admission'
import { findOwnAgentCli } from './agent-cli-own-install'
import { latestReleaseFor, updatePlan } from './agent-cli-update-plan'

it.skipIf(process.platform === 'win32')(
  'rejects a shadowing shim and a replacement link instead of probing a second installation',
  async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'direct-cli-')))
    const program = join(home, '.local/bin/omp')
    const other = join(home, 'mise')
    const magic =
      process.platform === 'darwin' ? [0xcf, 0xfa, 0xed, 0xfe] : [0x7f, 0x45, 0x4c, 0x46]
    vi.stubEnv('HOME', home)
    vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'main')
    launchEnv.HOME = home
    launchEnv.PATH = dirname(program)
    try {
      await mkdir(dirname(program), { recursive: true, mode: 0o700 })
      await writeFile(program, Buffer.from(magic), { mode: 0o755 })
      await writeFile(other, Buffer.from(magic), { mode: 0o755 })
      resolveCliCommandAsync.mockResolvedValue(program)
      const admitted = await directAutoInstall('omp', {}, () => true)
      expect(admitted?.cli.program).toBe(program)
      await chmod(home, 0o720)
      expect(await directAutoInstall('omp', {}, () => true)).toBeNull()
      await chmod(home, 0o700)
      resolveCliCommandAsync.mockResolvedValue(other)
      expect(await directAutoInstall('omp', {}, () => true)).toBeNull()
      resolveCliCommandAsync.mockResolvedValue(program)
      await rm(program)
      await symlink(other, program)
      expect(await directAutoInstall('omp', {}, () => true)).toBeNull()
    } finally {
      delete launchEnv.HOME
      launchEnv.PATH = ''
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'requires consent and idle ownership, then verifies each native update before allowing a retry',
  async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'direct-auto-')))
    const bin = join(home, '.local/bin')
    const omp = join(bin, 'omp')
    const copilot = join(bin, 'copilot')
    const magic =
      process.platform === 'darwin' ? [0xcf, 0xfa, 0xed, 0xfe] : [0x7f, 0x45, 0x4c, 0x46]
    const auto = {
      workspaceDir: home,
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'none' as const,
      branchPrefixCustom: '',
      agentCliUpdateMode: 'auto' as const
    }
    let settings: typeof auto & { agentCliAutoUpdateDefault?: 'on' } = {
      ...auto,
      agentCliAutoUpdateDefault: 'on'
    }
    let busy = true
    vi.stubEnv('HOME', home)
    vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'main')
    launchEnv.HOME = home
    launchEnv.PATH = bin
    const runner = createAgentCliAutoUpdate(
      { getSettings: () => settings },
      (agent) => !agent || agent === 'claude' || (agent === 'copilot' && busy),
      () => {}
    )
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const tick = async () => {
      const index = timers.mock.calls.findLastIndex(([callback]) => callback.name === 'tick')
      clearTimeout(timers.mock.results[index].value)
      await timers.mock.calls[index][0]()
    }
    try {
      await mkdir(bin, { recursive: true, mode: 0o700 })
      await mkdir(join(home, 'orca-profile'))
      for (const program of [omp, copilot]) {
        await writeFile(program, Buffer.from(magic), { mode: 0o755 })
        versions.set(program, program === omp ? '1.0.0' : 'GitHub Copilot CLI 1.0.0.')
      }
      resolveCliCommandAsync.mockImplementation(async (name: string) => join(bin, name))
      invalidateAgentCliReleaseCache()
      fetchMock.mockImplementation(async () => Response.json({ version: '1.1.0' }))
      let updateCopilot = false
      install.mockImplementation(async (spec: Parameters<typeof runAgentCliUpdater>[0]) => {
        const { program, args, valid, onStart } = spec
        if (!valid() || args.join(' ') !== 'update' || !versions.has(program)) {
          throw new Error('Unexpected updater launch')
        }
        onStart()
        if (program === omp || updateCopilot) {
          versions.set(program, program === omp ? 'omp/1.1.0' : 'GitHub Copilot CLI 1.1.0')
        }
        return { exitCode: 0 }
      })
      await runner.activate()
      await tick()
      expect((await runner.receipts()).receipts).toEqual([])
      settings = auto
      runner.schedule()
      const ordinary = (await directAutoInstall('omp', settings, () => true))!.cli
      const cold = directAutoOffer(settings, 'omp', () => true)
      let waiting: string | null = null
      const manual = checkThroughGate('omp', async () => {
        waiting = await installedVersion('omp', ordinary)
        return null
      })
      expect(await cold).toBeUndefined()
      await manual
      expect(waiting).toBe('1.0.0')
      versions.set(omp, 'omp/1.0.0')
      await tick()
      await tick()
      expect((await runner.receipts()).receipts).toEqual([])
      expect(await installedVersion('omp', ordinary, 'fresh')).toBe('1.0.0')
      const offer = await directAutoOffer(settings, 'omp', () => true)
      if (!offer || !('admit' in offer)) {
        throw new Error('Expected branded OMP')
      }
      versions.set(omp, '')
      expect(await installedVersion('omp', offer.cli, 'fresh')).toBeNull()
      versions.set(omp, 'omp/1.0.0')
      expect(await directAutoOffer(settings, 'omp', () => true)).toBeUndefined()
      expect(await installedVersion('omp', ordinary)).toBe('1.0.0')
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
      try {
        expect(await directAutoOffer(settings, 'omp', () => true)).toBeDefined()
      } finally {
        clock.mockRestore()
      }
      await tick()
      expect((await runner.receipts()).receipts).toMatchObject([
        { agent: 'omp', previousVersion: '1.0.0', targetVersion: '1.1.0', outcome: 'succeeded' }
      ])
      busy = false
      const config = join(home, '.copilot/settings.json')
      await mkdir(dirname(config))
      for (const denied of [
        '',
        '[]',
        '{}'.padStart(1024 * 1024 + 1),
        '{"autoUpdate": true',
        '{/* off */ "autoUpdate": false}',
        '{"autoUpdatesChannel": "prerelease"}'
      ]) {
        await writeFile(config, denied)
        await tick()
        expect((await runner.receipts()).receipts).toHaveLength(1)
      }
      await writeFile(config, '\uFEFF{/* stable */ "autoUpdate": true}')
      const offered = await directAutoOffer(settings, 'copilot', () => true)
      if (!offered || !('admit' in offered)) {
        throw new Error('Missing direct Copilot offer')
      }
      await writeFile(config, '{/* changed */ "autoUpdate": false}')
      expect(await offered.cli.resolveDirect?.()).toBeNull()
      await writeFile(config, '{/* stable */ "autoUpdatesChannel": "stable"}')
      await tick()
      const { receipts } = await runner.receipts()
      const failed = receipts.find((r) => r.agent === 'copilot')
      expect(failed).toMatchObject({ outcome: 'failed', failure: 'verification', retryable: true })
      if (!failed) {
        throw new Error('Missing Copilot receipt')
      }
      updateCopilot = true
      const retry = {
        agent: 'copilot' as const,
        targetVersion: '1.1.0',
        retryOfRequestId: failed.requestId,
        requestId: 'retry'
      }
      expect((await runner.autoRun(retry)).outcome).toBe('succeeded')
      expect(await runner.autoResult('retry')).toMatchObject({
        agent: 'copilot',
        outcome: 'succeeded'
      })
      expect((await runner.autoRun({ ...retry, requestId: 'again' })).outcome).toBe('deferred')
    } finally {
      timers.mockRestore()
      runner.dispose()
      versions.clear()
      install.mockReset()
      fetchMock.mockReset()
      resolveCliCommandAsync.mockReset()
      delete launchEnv.HOME
      launchEnv.PATH = ''
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }
)

// Volta's shims as volta-core writes them: a .cmd script on Windows, a link to volta-shim elsewhere.
// Its record of what each one runs is laid out as Volta 2.0.2 writes it.
describe('a Volta shim on PATH', () => {
  let home: string
  beforeEach(async () => {
    fetchMock.mockReset()
    invalidateAgentCliReleaseCache()
    home = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-volta-')))
    launchEnv.CLAUDE_CONFIG_DIR = home
    await writeFile(join(home, 'settings.json'), '{"autoUpdatesChannel":"stable"}')
    for (const folder of ['bin', 'tools/user/bins', 'lib']) {
      await mkdir(join(home, folder), { recursive: true })
    }
    await writeFile(join(home, 'lib/volta-shim'), '')
  })
  afterEach(async () => {
    delete launchEnv.CLAUDE_CONFIG_DIR
    delete launchEnv.VOLTA_HOME
    delete launchEnv.volta_home
    delete launchEnv.LOCALAPPDATA
    delete launchEnv.localappdata
    delete launchEnv.USERPROFILE
    await rm(home, { recursive: true, force: true })
  })

  async function install(name: string, pkg: string, shim: string, program: string) {
    await writeFile(
      join(home, `tools/user/bins/${name}.json`),
      JSON.stringify({ name, package: pkg, version: '1.0.0', manager: 'Npm' })
    )
    const file = join(home, 'tools/image/packages', pkg, program)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '')
    await (shim.endsWith('.cmd')
      ? writeFile(join(home, 'bin', shim), REAL_VOLTA_CMD)
      : symlink(join(home, 'lib/volta-shim'), join(home, 'bin', shim)))
    resolveCliCommandAsync.mockResolvedValue(join(home, 'bin', shim))
    return file
  }

  // STA-30004: Private/custom packages installed with Volta must never query registry.npmjs.org
  // and must stay Volta-owned even for agents whose non-Volta plan skips writesInstall.
  it('never queries the public npm registry for private or mismatched Volta packages', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ version: '9.9.9' }), { status: 200 }))
    const privateCases = [
      ['codex', 'codex', '@corp/codex', '1.0.0'],
      ['codex', 'codex', 'corp-codex', '1.0.0'],
      ['claude', 'claude', '@openai/codex', '1.0.0'],
      ['copilot', 'copilot', '@corp/copilot', '1.0.0'],
      ['kimi', 'kimi', '@corp/kimi', '1.0.0'],
      ['qwen-code', 'qwen', '@corp/qwen-code', '0.25.0']
    ] as const
    for (const [agent, bin, pkg, version] of privateCases) {
      await install(bin, pkg, `${bin}.cmd`, `${bin}.cmd`)
      const cli = await findOwnAgentCli(agent, {})
      expect(cli && updatePlan(agent, cli, version)).toEqual({
        runnable: false,
        command: `volta install ${pkg}@latest`
      })
      expect(cli && (await latestReleaseFor(agent, cli, version))).toBeNull()
    }
    expect(fetchMock).not.toHaveBeenCalled()

    // Official public npm packages installed with Volta still check the public registry.
    await install('codex', '@openai/codex', 'codex.cmd', 'codex.cmd')
    const official = await findOwnAgentCli('codex', {})
    expect(official && (await latestReleaseFor('codex', official, '0.170.0'))).toBe('9.9.9')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://registry.npmjs.org/@openai%2fcodex/latest',
      expect.anything()
    )
  })
})

it.skipIf(process.platform === 'win32')(
  'leaves a nested ChatGPT-bundled Codex CLI on PATH with its app',
  async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-bundle-')))
    try {
      const binary = join(
        home,
        'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
      )
      await mkdir(dirname(binary), { recursive: true })
      await writeFile(binary, '')
      await symlink(binary, join(home, 'codex'))
      fetchMock.mockReset()
      invalidateAgentCliReleaseCache()
      resolveCliCommandAsync.mockResolvedValue(join(home, 'codex'))
      const cli = await findOwnAgentCli('codex', {})
      expect
        .soft(cli && updatePlan('codex', cli, '0.180.0-alpha.5.1'))
        .toEqual({ runnable: false, command: 'https://chatgpt.com/codex' })
      expect
        .soft(cli && (await latestReleaseFor('codex', cli, '0.180.0-alpha.5.1')))
        .toBe('0.180.0-alpha.5.1')
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
