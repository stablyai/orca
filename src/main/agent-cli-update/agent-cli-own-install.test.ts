import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REAL_VOLTA_CMD } from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

const { fetchMock, resolveCliCommandAsync, launchEnv } = vi.hoisted(() => {
  const launchEnv: Record<string, string> = { PATH: '' }
  return { fetchMock: vi.fn(), resolveCliCommandAsync: vi.fn(), launchEnv }
})

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: fetchMock }) }))

vi.mock('#shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync
}))
vi.mock('../runtime/agent-session/launch/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: async () => launchEnv
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(tmpdir(), 'orca-profile')
}))
vi.mock('../agent-acp/acp-launch-registry', () => ({ acpLaunchSpecFor: () => null }))
// The host's package managers are not part of these cases.
vi.mock('./agent-cli-system-package', () => ({
  systemPackageFor: async () => null,
  invalidateSystemPackages: () => {}
}))

import { invalidateAgentCliReleaseCache } from './agent-cli-latest-release'
import { findOwnAgentCli, launchedAgentCliOwner } from './agent-cli-own-install'
import { latestReleaseFor, updatePlan } from './agent-cli-update-plan'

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

it.skipIf(process.platform === 'win32')(
  "never takes Orca's copy behind a PATH link, or a version manager's shim, for the user's own",
  async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-owner-')))
    const orca = join(tmpdir(), 'orca-profile', 'agent-runtimes', `owner-test-${process.pid}`)
    try {
      await mkdir(join(home, 'shims'))
      await mkdir(orca, { recursive: true })
      for (const file of [join(orca, 'claude'), join(home, 'own'), join(home, 'shims/claude')]) {
        await writeFile(file, '')
      }
      await symlink(join(orca, 'claude'), join(home, 'claude'))
      const owner = (command: string) => launchedAgentCliOwner({ command })
      expect(await owner(join(home, 'claude'))).toBe('orca')
      expect(await owner(join(home, 'shims/claude'))).toBe('unknown')
      expect(await owner(join(home, 'own'))).toBe('own')
    } finally {
      await rm(home, { recursive: true, force: true })
      await rm(orca, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'pins the active uv tool directory behind a link and respects the Vibe alias',
  async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-vibe-')))
    try {
      const tools = join(home, 'uv', 'tools')
      const program = join(tools, 'mistral-vibe', 'bin', 'mistral-vibe')
      await mkdir(dirname(program), { recursive: true })
      await writeFile(program, '')
      await symlink(tools, join(home, 'linked'))
      resolveCliCommandAsync.mockImplementation(async (name: string) =>
        name === 'mistral-vibe' ? program : name
      )
      launchEnv.UV_TOOL_DIR = join(home, 'linked')
      const found = await findOwnAgentCli('mistral-vibe', {})
      expect(found?.env.UV_TOOL_DIR).toBe(tools)
      expect(updatePlan('mistral-vibe', found!, '3.2.3')).toEqual({
        runnable: true,
        program: 'uv',
        args: ['tool', 'upgrade', 'mistral-vibe']
      })
      delete launchEnv.UV_TOOL_DIR
      launchEnv.XDG_DATA_HOME = join(home, 'other')
      const other = await findOwnAgentCli('mistral-vibe', {})
      expect(updatePlan('mistral-vibe', other!, '3.2.3')).toEqual({
        runnable: false,
        command: 'mistral-vibe update'
      })
    } finally {
      delete launchEnv.UV_TOOL_DIR
      delete launchEnv.XDG_DATA_HOME
      resolveCliCommandAsync.mockReset()
      await rm(home, { recursive: true, force: true })
    }
  }
)
