import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  npmProgNodeShim,
  REAL_VOLTA_CMD
} from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

const { fetchMock, resolveCliCommandAsync, launchEnv } = vi.hoisted(() => {
  const launchEnv: Record<string, string> = { PATH: '' }
  return { fetchMock: vi.fn(), resolveCliCommandAsync: vi.fn(), launchEnv }
})

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: fetchMock }) }))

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
// The host's package managers are not part of these cases.
vi.mock('./agent-cli-system-package', () => ({
  systemPackageFor: async () => null,
  invalidateSystemPackages: () => {}
}))

import { invalidateAgentCliReleaseCache } from './agent-cli-latest-release'
import { findOwnAgentCli } from './agent-cli-own-install'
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

it('sends only a standalone dsh to npm, which would overwrite the desktop app command', async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-dsh-')))
  try {
    const install = 'D:\\Applications\\Deepseek'
    const desktopShim = [
      '@echo off',
      'set "ELECTRON_RUN_AS_NODE=1"',
      `"${install}\\DeepSeek Harness.exe" "${install}\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %*`,
      ''
    ].join('\r\n')
    const appLauncher = join(folder, 'Deepseek/resources/runtime/cli/bin/dsh.cmd')
    const pathShim = join(folder, 'npm/dsh.cmd')
    await mkdir(dirname(appLauncher), { recursive: true })
    await mkdir(dirname(pathShim), { recursive: true })
    await writeFile(appLauncher, '')
    const releaseOf = async (program: string) => {
      resolveCliCommandAsync.mockResolvedValue(program)
      const cli = await findOwnAgentCli('dsh', {})
      return cli && (await latestReleaseFor('dsh', cli, '0.3.0-rc.5'))
    }
    fetchMock.mockReset()
    invalidateAgentCliReleaseCache()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ version: '9.9.9' }), { status: 200 }))

    expect.soft(await releaseOf(appLauncher)).toBe('0.3.0-rc.5')
    await writeFile(pathShim, desktopShim)
    expect.soft(await releaseOf(pathShim)).toBe('0.3.0-rc.5')
    // The app replaces its exe on an upgrade and leaves the shim, so the exe dates the version.
    expect
      .soft((await findOwnAgentCli('dsh', {}))?.realPath)
      .toBe('D:\\Applications\\Deepseek\\DeepSeek Harness.exe')

    await writeFile(pathShim, npmProgNodeShim('node_modules\\@deepseek-ai\\dsh\\lib\\bin.js'))
    expect(await releaseOf(pathShim)).toBe('9.9.9')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
