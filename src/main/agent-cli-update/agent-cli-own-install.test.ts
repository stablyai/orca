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

import { installedVersion } from './agent-cli-installed-version'
import { invalidateAgentCliReleaseCache } from './agent-cli-latest-release'
import { findOwnAgentCli } from './agent-cli-own-install'
import { latestReleaseFor, updatePlan } from './agent-cli-update-plan'
import { checkAgentCliUpdates } from './agent-cli-update-service'
import { parseDshDesktopCmdShim } from './dsh-desktop-install'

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

describe('DeepSeek Harness Desktop detection and version refresh (#83444)', () => {
  const npmShim = (rel: string) =>
    `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*\r\n`

  const desktopShim = (exe: string, script: string) =>
    `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${exe}" "${script}" %*\r\n`

  afterEach(() => {
    delete launchEnv.LOCALAPPDATA
    delete launchEnv.USERPROFILE
    launchEnv.PATH = ''
  })

  it('parses only exact DSH Desktop ELECTRON_RUN_AS_NODE shims with matching app dirs', () => {
    const appDir = 'D:\\Applications\\Deepseek'
    const exe = `${appDir}\\DeepSeek Harness.exe`
    const script = `${appDir}\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js`
    expect(parseDshDesktopCmdShim(desktopShim(exe, script))).toEqual({
      exePath: exe,
      scriptPath: script,
      appDir,
      resourcesDir: 'resources'
    })
    for (const bad of [
      desktopShim(
        'D:\\OtherApp\\OtherApp.exe',
        'D:\\OtherApp\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js'
      ),
      desktopShim(
        exe,
        'D:\\OtherDir\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js'
      ),
      desktopShim(exe, `${appDir}\\resources\\app.asar\\dsh\\..\\evil.js`),
      desktopShim(exe, 'D:evil.js'),
      desktopShim(exe, script).replace('%*', '%1'),
      `${desktopShim(exe, script)}echo extra\r\n`,
      desktopShim(exe, script).replace('ELECTRON_RUN_AS_NODE=1', 'OTHER=1'),
      '@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"D:\\Applications\\Deepseek\\DeepSeek Harness.exe"\r\n'
    ]) {
      expect(parseDshDesktopCmdShim(bad)).toBeNull()
    }
  })

  it('classifies custom-dir desktop shims and runtime CLIs as bundled while preserving npm and negative controls', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-desktop-83444-')))
    try {
      fetchMock.mockReset()
      invalidateAgentCliReleaseCache()
      fetchMock.mockImplementation(async () => Response.json({ version: '0.3.0-rc.4' }))

      const customDir = join(root, 'Applications', 'Deepseek')
      const exe = join(customDir, 'DeepSeek Harness.exe')
      const asar = join(customDir, 'resources', 'app.asar')
      const updateYml = join(customDir, 'resources', 'app-update.yml')
      const runtimeCli = join(customDir, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd')
      await mkdir(dirname(runtimeCli), { recursive: true })
      await writeFile(exe, '')
      await writeFile(asar, '')
      await writeFile(
        updateYml,
        'url: https://download.deepseek.com/dsh-desk/feeds/win-x64/\nchannel: stable\n'
      )
      await writeFile(runtimeCli, '')

      const shimDir = join(root, 'AppData', 'Roaming', 'npm')
      const desktopLauncher = join(shimDir, 'dsh.cmd')
      await mkdir(shimDir, { recursive: true })
      await writeFile(
        desktopLauncher,
        desktopShim(exe, join(asar, 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))
      )

      const standardCli = join(
        root,
        'Programs',
        'DeepSeek Harness',
        'resources',
        'runtime',
        'cli',
        'bin',
        'dsh.cmd'
      )
      await mkdir(dirname(standardCli), { recursive: true })
      await writeFile(standardCli, '')

      for (const path of [desktopLauncher, runtimeCli, standardCli]) {
        resolveCliCommandAsync.mockResolvedValue(path)
        const cli = await findOwnAgentCli('dsh', {})
        expect(cli && updatePlan('dsh', cli, '0.3.0-rc.5')).toEqual({
          runnable: false,
          command: 'https://deepseek-harness.github.io/deepseek-harness/'
        })
        expect(cli && (await latestReleaseFor('dsh', cli, '0.3.0-rc.5'))).toBe('0.3.0-rc.5')
      }
      expect(fetchMock).not.toHaveBeenCalled()

      // Negative controls: similar dir, other app, and broken launcher must not match desktop.
      const similarDir = join(
        root,
        'Applications',
        'DeepSeek Harness Copy',
        'resources',
        'runtime',
        'cli',
        'bin',
        'dsh.cmd'
      )
      const otherAppCli = join(
        root,
        'Applications',
        'OtherApp',
        'resources',
        'runtime',
        'cli',
        'bin',
        'dsh.cmd'
      )
      const brokenLauncher = join(root, 'broken', 'dsh.cmd')
      await mkdir(dirname(similarDir), { recursive: true })
      await mkdir(dirname(otherAppCli), { recursive: true })
      await mkdir(dirname(brokenLauncher), { recursive: true })
      await writeFile(similarDir, '')
      await writeFile(join(root, 'Applications', 'OtherApp', 'OtherApp.exe'), '')
      await writeFile(join(root, 'Applications', 'OtherApp', 'resources', 'app-update.yml'), '')
      await writeFile(otherAppCli, '')
      await writeFile(
        brokenLauncher,
        desktopShim(
          join(root, 'missing', 'DeepSeek Harness.exe'),
          join(
            root,
            'missing',
            'resources',
            'app.asar',
            'dsh',
            'node_modules',
            '@deepseek-ai',
            'dsh',
            'lib',
            'bin.js'
          )
        )
      )
      for (const path of [similarDir, otherAppCli, brokenLauncher]) {
        resolveCliCommandAsync.mockResolvedValue(path)
        const cli = await findOwnAgentCli('dsh', {})
        expect(cli?.dshDesktop).toBeUndefined()
      }

      // Standalone npm shim still uses the npm channel and update command.
      const npmDir = join(root, 'standalone-npm')
      const npmBin = join(npmDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
      const npmCmd = join(npmDir, 'dsh.cmd')
      await mkdir(dirname(npmBin), { recursive: true })
      await writeFile(npmBin, '')
      await writeFile(npmCmd, npmShim('node_modules\\@deepseek-ai\\dsh\\lib\\bin.js'))
      resolveCliCommandAsync.mockResolvedValue(npmCmd)
      const npmCli = await findOwnAgentCli('dsh', {})
      expect(npmCli?.dshDesktop).toBeUndefined()
      expect(npmCli && updatePlan('dsh', npmCli, '0.2.2-rc.5')).toEqual({
        runnable: false,
        command: 'npm install -g @deepseek-ai/dsh@latest'
      })
      expect(npmCli && (await latestReleaseFor('dsh', npmCli, '0.2.2-rc.5'))).toBe('0.3.0-rc.4')
      expect(fetchMock).toHaveBeenCalledWith(
        'https://registry.npmjs.org/@deepseek-ai%2fdsh/latest',
        expect.anything()
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'invalidates cached desktop version when app-update.yml changes and bypasses cache on refreshModelList',
    async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-refresh-83444-')))
      try {
        fetchMock.mockReset()
        invalidateAgentCliReleaseCache()
        fetchMock.mockImplementation(async (url: string) =>
          Response.json(
            url.includes('registry.npmjs.org') ? { version: '0.3.0-rc.4' } : { models: [] }
          )
        )

        const stateFile = join(root, 'version.txt')
        const scriptBody = `#!/bin/sh\nIFS= read -r v < "${stateFile}" || [ -n "$v" ] || exit 1\nif [ "$v" = "FAIL" ]; then exit 1; fi\nprintf '%s\\n' "$v"\n`
        await writeFile(stateFile, '0.2.2-rc.5')

        // Custom desktop install: app-update.yml change invalidates cache even with unchanged launcher.
        const desktopDir = join(root, 'custom-dsh')
        const desktopExe = join(desktopDir, 'DeepSeek Harness.exe')
        const updateYml = join(desktopDir, 'resources', 'app-update.yml')
        const desktopCli = join(desktopDir, 'resources', 'runtime', 'cli', 'bin', 'dsh')
        await mkdir(dirname(desktopCli), { recursive: true })
        await writeFile(desktopExe, '')
        await writeFile(updateYml, 'url: https://download.deepseek.com/dsh-desk/feeds/win-x64/\n')
        await writeFile(desktopCli, scriptBody, { mode: 0o755 })

        resolveCliCommandAsync.mockResolvedValue(desktopCli)
        const dshCli = await findOwnAgentCli('dsh', {})
        expect(dshCli && (await installedVersion('dsh', dshCli, false))).toBe('0.2.2-rc.5')
        await writeFile(stateFile, '0.3.0-rc.5')
        expect(dshCli && (await installedVersion('dsh', dshCli, false))).toBe('0.2.2-rc.5')
        await writeFile(
          updateYml,
          'url: https://download.deepseek.com/dsh-desk/feeds/win-x64/\nchannel: stable\n'
        )
        expect(dshCli && (await installedVersion('dsh', dshCli, false))).toBe('0.3.0-rc.5')

        // Unchanged standalone launcher: background check stays cached; manual refresh reads live version.
        const standaloneCli = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'bin', 'dsh')
        await mkdir(dirname(standaloneCli), { recursive: true })
        await writeFile(standaloneCli, scriptBody, { mode: 0o755 })
        resolveCliCommandAsync.mockResolvedValue(standaloneCli)

        await writeFile(stateFile, '0.2.2-rc.5')
        expect(await checkAgentCliUpdates({}, ['dsh'])).toMatchObject({
          updates: [
            {
              agent: 'dsh',
              installedVersion: '0.2.2-rc.5',
              latestVersion: '0.3.0-rc.4',
              command: 'npm install -g @deepseek-ai/dsh@latest',
              runnable: false
            }
          ],
          current: []
        })

        await writeFile(stateFile, '0.3.0-rc.5')
        // Background check still sees cached 0.2.2-rc.5.
        expect(await checkAgentCliUpdates({}, ['dsh'])).toMatchObject({
          updates: [{ agent: 'dsh', installedVersion: '0.2.2-rc.5', latestVersion: '0.3.0-rc.4' }]
        })
        // Manual refresh reads live 0.3.0-rc.5 (>= npm 0.3.0-rc.4) and clears the stale prompt.
        expect(await checkAgentCliUpdates({}, ['dsh'], { refreshModelList: true })).toMatchObject({
          updates: [],
          current: ['dsh']
        })
        // Equal version is current.
        await writeFile(stateFile, '0.3.0-rc.4')
        expect(await checkAgentCliUpdates({}, ['dsh'], { refreshModelList: true })).toMatchObject({
          updates: [],
          current: ['dsh']
        })
        // Probe failure is not reported as current.
        await writeFile(stateFile, 'FAIL')
        expect(await checkAgentCliUpdates({}, ['dsh'], { refreshModelList: true })).toMatchObject({
          updates: [],
          current: []
        })
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  )
})
