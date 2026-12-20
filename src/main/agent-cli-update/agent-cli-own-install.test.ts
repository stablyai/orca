import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REAL_CODEX_CMD,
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
import { findOwnAgentCli, unwritableInstallDirectory } from './agent-cli-own-install'
import { latestReleaseFor, updatePlan } from './agent-cli-update-plan'
import { agentCliUpdaterLaunch } from './agent-cli-updater-environment'

describe('a Windows .cmd on PATH', () => {
  let dir: string
  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-')))
    // npm's cmd-shim output for Claude Code's native bin/claude.exe.
    await writeFile(
      join(dir, 'claude.cmd'),
      '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n' +
        '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n'
    )
    await writeFile(join(dir, 'codex.cmd'), REAL_CODEX_CMD)
    await writeFile(
      join(dir, 'wrapper.cmd'),
      '@set CLAUDE_CONFIG_DIR=%USERPROFILE%\\.claude-work\r\n@"%USERPROFILE%\\.local\\bin\\claude.exe" %*\r\n'
    )
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  it.each([
    ['claude.cmd', /node_modules\\@anthropic-ai\\claude-code\\bin\\claude\.exe$/],
    ['codex.cmd', /node_modules\\@openai\\codex\\bin\\codex\.js$/]
  ])('%s resolves to the package file its shim runs', async (shim, installed) => {
    resolveCliCommandAsync.mockResolvedValue(join(dir, shim))
    const cli = await findOwnAgentCli('claude', {})
    expect(cli?.program).toBe(join(dir, shim))
    expect(cli?.realPath).toMatch(installed)
  })

  // A hand-written wrapper around a native claude.exe updates with it.
  it('keeps a wrapper that is not a package shim', async () => {
    resolveCliCommandAsync.mockResolvedValue(join(dir, 'wrapper.cmd'))
    expect((await findOwnAgentCli('claude', {}))?.realPath).toBe(join(dir, 'wrapper.cmd'))
  })
})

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

  // Claude Code follows the user's channel; every other package follows npm's latest.
  it.each([
    ['codex', '@openai/codex', 'volta install @openai/codex@latest'],
    ['qwen-code', '@qwen-code/qwen-code', 'volta install @qwen-code/qwen-code@latest'],
    ['claude', '@anthropic-ai/claude-code', 'volta install @anthropic-ai/claude-code@stable']
  ] as const)('%s updates through Volta', async (agent, pkg, command) => {
    const windows = await install('cli', pkg, 'cli.cmd', 'cli.cmd')
    const onWindows = await findOwnAgentCli(agent, {})
    expect(onWindows?.realPath).toBe(windows)
    expect(onWindows && updatePlan(agent, onWindows, '0.1.0')).toEqual({ runnable: false, command })
    if (process.platform !== 'win32') {
      const file = await install('cli', pkg, 'cli', 'bin/cli')
      const cli = await findOwnAgentCli(agent, {})
      expect(cli?.realPath).toBe(file)
      expect(cli && updatePlan(agent, cli, '0.1.0')).toEqual({ runnable: false, command })
    }
  })

  // Run from a home folder with its own package.json, the shim starts that project's copy.
  it('makes no offer for a CLI that is not the package it recorded', async () => {
    await install('codex', '@openai/codex', 'codex.cmd', 'codex.cmd')
    const folder = join(home, 'tools/image/packages/@openai/codex/node_modules/@openai/codex')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'package.json'), '{"version":"0.177.3"}')
    const cli = await findOwnAgentCli('codex', {})
    expect(cli && (await latestReleaseFor('codex', cli, '0.170.0'))).toBeNull()
  })

  // STA-30003: Windows PATH junction / symlink outside Volta pointing to Volta's bin dir,
  // plus VOLTA_HOME / LOCALAPPDATA / USERPROFILE fallbacks without misclassifying non-Volta shims.
  it('detects a Windows Volta .cmd shim reached through a PATH junction or VOLTA_HOME', async () => {
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-junction-')))
    try {
      const target = await install('codex', '@openai/codex', 'codex.cmd', 'codex.cmd')
      const junction = join(outside, 'volta-bin')
      await symlink(join(home, 'bin'), junction, process.platform === 'win32' ? 'junction' : 'dir')
      resolveCliCommandAsync.mockResolvedValue(join(junction, 'codex.cmd'))
      const viaJunction = await findOwnAgentCli('codex', {})
      expect(viaJunction?.realPath).toBe(target)
      expect(viaJunction && updatePlan('codex', viaJunction, '0.177.3')).toEqual({
        runnable: false,
        command: 'volta install @openai/codex@latest'
      })

      if (process.platform !== 'win32') {
        const linkDir = join(outside, 'file-link')
        await mkdir(linkDir, { recursive: true })
        await symlink(join(home, 'bin', 'codex.cmd'), join(linkDir, 'codex.cmd'))
        resolveCliCommandAsync.mockResolvedValue(join(linkDir, 'codex.cmd'))
        expect((await findOwnAgentCli('codex', {}))?.realPath).toBe(target)
      }

      // Relocated Volta .cmd shim resolves via case-insensitive VOLTA_HOME.
      launchEnv.volta_home = home
      await writeFile(join(outside, 'codex.cmd'), REAL_VOLTA_CMD)
      resolveCliCommandAsync.mockResolvedValue(join(outside, 'codex.cmd'))
      const viaVoltaHome = await findOwnAgentCli('codex', {})
      expect(viaVoltaHome?.realPath).toBe(target)
      expect(viaVoltaHome && updatePlan('codex', viaVoltaHome, '0.177.3')).toEqual({
        runnable: false,
        command: 'volta install @openai/codex@latest'
      })

      // Default Windows %LOCALAPPDATA%\Volta and %USERPROFILE%\AppData\Local\Volta resolve when VOLTA_HOME is unset.
      delete launchEnv.volta_home
      const userProfile = join(outside, 'user-profile')
      const localAppData = join(userProfile, 'AppData', 'Local')
      const defaultVolta = join(localAppData, 'Volta')
      await mkdir(join(defaultVolta, 'tools/user/bins'), { recursive: true })
      await writeFile(
        join(defaultVolta, 'tools/user/bins/codex.json'),
        JSON.stringify({
          name: 'codex',
          package: '@openai/codex',
          version: '1.0.0',
          manager: 'Npm'
        })
      )
      const defaultTarget = join(defaultVolta, 'tools/image/packages/@openai/codex/codex.cmd')
      await mkdir(dirname(defaultTarget), { recursive: true })
      await writeFile(defaultTarget, '')

      launchEnv.localappdata = localAppData
      resolveCliCommandAsync.mockResolvedValue(join(outside, 'codex.cmd'))
      expect((await findOwnAgentCli('codex', {}))?.realPath).toBe(defaultTarget)

      delete launchEnv.localappdata
      launchEnv.USERPROFILE = userProfile
      expect((await findOwnAgentCli('codex', {}))?.realPath).toBe(defaultTarget)

      // Non-Volta .cmd (even in Volta's own bin/ beside codex.json) and native .exe never match Volta.
      delete launchEnv.USERPROFILE
      launchEnv.VOLTA_HOME = home
      await writeFile(join(home, 'bin', 'codex.cmd'), REAL_CODEX_CMD)
      resolveCliCommandAsync.mockResolvedValue(join(home, 'bin', 'codex.cmd'))
      const npmInVoltaBin = await findOwnAgentCli('codex', {})
      expect(npmInVoltaBin?.managedPackage).toBeUndefined()
      expect(npmInVoltaBin && updatePlan('codex', npmInVoltaBin, '0.177.3')).toEqual({
        runnable: true,
        args: ['update']
      })

      await writeFile(join(home, 'bin', 'codex.exe'), '')
      resolveCliCommandAsync.mockResolvedValue(join(home, 'bin', 'codex.exe'))
      expect((await findOwnAgentCli('codex', {}))?.managedPackage).toBeUndefined()
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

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

// mise links every shim to its own binary; answers are those of mise 2026.12.6.
describe.skipIf(process.platform === 'win32')('a CLI mise installed', () => {
  let dir: string
  let codex: string
  const answer = (file: string, text: string) => writeFile(join(dir, file), text)

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-mise-')))
    codex = join(dir, 'installs/npm-openai-codex/0.177.3/node_modules/.bin/codex')
    const npmGlobal = join(dir, 'installs/node/24.24.0/lib/node_modules/@openai/codex/bin/codex.js')
    for (const file of [codex, npmGlobal, join(dir, 'shims/codex'), join(dir, 'bin/mise')]) {
      await mkdir(dirname(file), { recursive: true })
    }
    await writeFile(codex, '')
    await writeFile(npmGlobal, '')
    await writeFile(
      join(dir, 'bin/mise'),
      `#!/bin/sh\n/bin/cat "${dir}/$1.err" >&2 2>/dev/null\n/bin/cat "${dir}/$1.out"\n`,
      { mode: 0o755 }
    )
    await symlink(join(dir, 'bin/mise'), join(dir, 'shims/codex'))
    await answer('which.out', `${codex}\n`)
    await listCodexAs('0.177.3')
    await answer('outdated.out', '{"npm:@openai/codex":{"current":"0.177.3","latest":"0.177.4"}}')
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const listTool = (tool: string, version: string, install_path: string) =>
    answer(
      'ls.out',
      JSON.stringify({
        [tool]: [{ version, requested_version: 'latest', install_path, active: true }]
      })
    )
  const listCodexAs = (requested: string) =>
    answer(
      'ls.out',
      JSON.stringify({
        node: [{ version: '24.24.0', install_path: join(dir, 'installs/node/24.24.0') }],
        'npm:@openai/codex': [
          {
            version: '0.177.3',
            requested_version: requested,
            install_path: join(dir, 'installs/npm-openai-codex/0.177.3'),
            active: true
          }
        ]
      })
    )

  async function find(program: string) {
    resolveCliCommandAsync.mockImplementation(async (command: string) =>
      command === 'mise' ? join(dir, 'bin/mise') : program
    )
    const cli = await findOwnAgentCli('codex', {})
    if (!cli) {
      throw new Error('codex was not found')
    }
    return cli
  }

  it.each([
    ['its shim', () => join(dir, 'shims/codex')],
    ['the activated PATH', () => codex]
  ])('updates through mise to the version mise offers, found by %s', async (_layout, program) => {
    const cli = await find(program())
    expect(updatePlan('codex', cli, '0.177.3')).toEqual({
      runnable: false,
      command: 'mise -C ~ upgrade --bump npm:@openai/codex'
    })
    expect(await latestReleaseFor('codex', cli, '0.177.3')).toBe('0.177.4')
  })

  // Plain `mise upgrade` never moves an exact pin, and `--bump` would leave a range the user chose.
  it('bumps only an exact pin', async () => {
    await listCodexAs('latest')
    expect(updatePlan('codex', await find(codex), '0.177.3')).toEqual({
      runnable: false,
      command: 'mise -C ~ upgrade npm:@openai/codex'
    })
  })

  it("leaves a package npm installed into mise's Node to npm", async () => {
    const script = join(dir, 'installs/node/24.24.0/lib/node_modules/@openai/codex/bin/codex.js')
    await answer('which.out', `${script}\n`)
    const cli = await find(join(dir, 'shims/codex'))
    expect(cli.realPath).toBe(script)
    expect(updatePlan('codex', cli, '0.177.3')).toEqual({ runnable: true, args: ['update'] })
  })

  // Offline, mise exits 0 with the same `{}`.
  it.each([
    ['current', '', '0.177.3'],
    ['unknown', 'mise WARN  Could not check 1 tool for updates: npm:@openai/codex', null]
  ])('reads an empty answer as %s', async (_state, stderr, latest) => {
    await answer('outdated.out', '{}')
    await answer('outdated.err', stderr)
    expect(await latestReleaseFor('codex', await find(codex), '0.177.3')).toBe(latest)
  })

  // By default mise keeps the old version directory (upgrade.prune_after = 24h); creating the new sibling
  // version folder alone (without editing mise.toml) must refresh the cached shim target and inventory at once.
  it('refreshes the cached shim target when mise upgrades while keeping the old version folder', async () => {
    launchEnv.HOME = dir
    try {
      const shim = join(dir, 'shims/codex')
      expect((await find(shim)).realPath).toBe(codex)

      const upgraded = join(dir, 'installs/npm-openai-codex/0.177.4/node_modules/.bin/codex')
      await mkdir(dirname(upgraded), { recursive: true })
      await writeFile(upgraded, '')
      await answer('which.out', `${upgraded}\n`)
      await listTool('npm:@openai/codex', '0.177.4', join(dir, 'installs/npm-openai-codex/0.177.4'))

      const next = await find(shim)
      expect(next.realPath).toBe(upgraded)
      expect(updatePlan('codex', next, '0.177.4')).toEqual({
        runnable: false,
        command: 'mise -C ~ upgrade npm:@openai/codex'
      })
    } finally {
      delete launchEnv.HOME
    }
  })

  // On an activated PATH, moving to a newly upgraded version misses the cached inventory and rereads it once.
  it('rereads the cached mise inventory when an activated PATH moves to a newly installed version', async () => {
    expect((await find(codex)).managedPackage?.installedVersion).toBe('0.177.3')

    const upgraded = join(dir, 'installs/npm-openai-codex/0.177.4/node_modules/.bin/codex')
    await mkdir(dirname(upgraded), { recursive: true })
    await writeFile(upgraded, '')
    await listTool('npm:@openai/codex', '0.177.4', join(dir, 'installs/npm-openai-codex/0.177.4'))

    const next = await find(upgraded)
    expect(next.managedPackage?.installedVersion).toBe('0.177.4')
    expect(updatePlan('codex', next, '0.177.4')).toEqual({
      runnable: false,
      command: 'mise -C ~ upgrade npm:@openai/codex'
    })
  })

  // For mise `http:` tools (Cursor, Grok), `installs/<tool>/<ver>` symlinks into `http-tarballs/<hash>/`.
  // Upgrading adds a new hash folder beside the old one; both `installs/<tool>` and `http-tarballs` must trigger a refresh.
  it('refreshes the cached shim target when an http-tarballs mise tool upgrades while keeping the old hash folder', async () => {
    launchEnv.HOME = dir
    try {
      const oldTarball = join(dir, 'http-tarballs/aaa111/grok')
      const oldInstallLink = join(dir, 'installs/grok/1.0.0')
      const oldTarget = join(oldInstallLink, 'grok')
      const shim = join(dir, 'shims/grok')
      await mkdir(dirname(oldTarball), { recursive: true })
      await mkdir(dirname(oldInstallLink), { recursive: true })
      await writeFile(oldTarball, '')
      await symlink(dirname(oldTarball), oldInstallLink)
      await symlink(join(dir, 'bin/mise'), shim)
      await answer('which.out', `${oldTarget}\n`)
      await listTool('grok', '1.0.0', oldInstallLink)

      resolveCliCommandAsync.mockImplementation(async (command: string) =>
        command === 'mise' ? join(dir, 'bin/mise') : shim
      )
      const first = await findOwnAgentCli('grok', {})
      expect(first?.realPath).toBe(oldTarball)

      // Upgrade installs a new tarball hash + version symlink while keeping the old tarball on disk.
      const newTarball = join(dir, 'http-tarballs/bbb222/grok')
      const newInstallLink = join(dir, 'installs/grok/1.0.1')
      const newTarget = join(newInstallLink, 'grok')
      await mkdir(dirname(newTarball), { recursive: true })
      await writeFile(newTarball, '')
      await symlink(dirname(newTarball), newInstallLink)
      await answer('which.out', `${newTarget}\n`)
      await listTool('grok', '1.0.1', newInstallLink)

      const next = await findOwnAgentCli('grok', {})
      expect(next?.realPath).toBe(newTarball)
      expect(next?.managedPackage?.installedVersion).toBe('1.0.1')
    } finally {
      delete launchEnv.HOME
    }
  })

  // Editing an existing conf.d/*.toml file (direct, symlinked, or nested) in place does not change
  // its parent directory stat; switching to an already-installed unpinned version must drop `--bump`.
  async function expectInPlaceConfDEditRefreshes(
    backingFile: string,
    unchangedDirs: readonly string[]
  ) {
    // Pre-install version B before the first check so installs/npm-openai-codex never changes.
    const versionB = join(dir, 'installs/npm-openai-codex/0.177.4/node_modules/.bin/codex')
    await mkdir(dirname(versionB), { recursive: true })
    await writeFile(versionB, '')

    const shim = join(dir, 'shims/codex')
    const first = await find(shim)
    expect(first.realPath).toBe(codex)
    expect(updatePlan('codex', first, '0.177.3')).toEqual({
      runnable: false,
      command: 'mise -C ~ upgrade --bump npm:@openai/codex'
    })

    const mtimesBefore = await Promise.all(
      unchangedDirs.map(async (folder) => (await stat(folder)).mtimeMs)
    )
    const fileMtimeBefore = (await stat(backingFile)).mtimeMs
    await writeFile(backingFile, '[tools]\n"npm:@openai/codex" = "latest"\n')
    const future = new Date(fileMtimeBefore + 2_000)
    await utimes(backingFile, future, future)
    const mtimesAfter = await Promise.all(
      unchangedDirs.map(async (folder) => (await stat(folder)).mtimeMs)
    )
    expect(mtimesAfter).toEqual(mtimesBefore)

    await answer('which.out', `${versionB}\n`)
    await listTool('npm:@openai/codex', '0.177.4', join(dir, 'installs/npm-openai-codex/0.177.4'))

    const next = await find(shim)
    expect(next.realPath).toBe(versionB)
    expect(next.managedPackage?.installedVersion).toBe('0.177.4')
    expect(next.managedPackage?.overridesPin).toBe(false)
    expect(updatePlan('codex', next, '0.177.4')).toEqual({
      runnable: false,
      command: 'mise -C ~ upgrade npm:@openai/codex'
    })
  }

  it('refreshes cached mise owner and shim target when a conf.d file is edited in place', async () => {
    launchEnv.HOME = dir
    try {
      const confDir = join(dir, '.config/mise/conf.d')
      const confFile = join(confDir, 'agents.toml')
      await mkdir(confDir, { recursive: true })
      await writeFile(confFile, '[tools]\n"npm:@openai/codex" = "0.177.3"\n')
      await expectInPlaceConfDEditRefreshes(confFile, [confDir])
    } finally {
      delete launchEnv.HOME
    }
  })

  it('refreshes cached mise owner when a symlinked MISE_CONFIG_DIR conf.d target is edited in place', async () => {
    launchEnv.HOME = dir
    launchEnv.MISE_CONFIG_DIR = join(dir, 'custom-mise')
    try {
      const confDir = join(dir, 'custom-mise/conf.d')
      const confFile = join(confDir, 'agents.toml')
      const backingFile = join(dir, 'dotfiles/agents.toml')
      await mkdir(confDir, { recursive: true })
      await mkdir(dirname(backingFile), { recursive: true })
      await writeFile(backingFile, '[tools]\n"npm:@openai/codex" = "0.177.3"\n')
      await symlink(backingFile, confFile)
      await expectInPlaceConfDEditRefreshes(backingFile, [confDir])
    } finally {
      delete launchEnv.MISE_CONFIG_DIR
      delete launchEnv.HOME
    }
  })

  it('refreshes cached mise owner when a nested conf.d file is edited in place', async () => {
    launchEnv.HOME = dir
    try {
      const confDir = join(dir, '.config/mise/conf.d')
      const nestedDir = join(confDir, 'team')
      const confFile = join(nestedDir, 'agents.toml')
      await mkdir(nestedDir, { recursive: true })
      await writeFile(confFile, '[tools]\n"npm:@openai/codex" = "0.177.3"\n')
      await expectInPlaceConfDEditRefreshes(confFile, [confDir, nestedDir])
    } finally {
      delete launchEnv.HOME
    }
  })
})

// A self-updater can't replace a file in a folder this account can't write; Homebrew and Windows are judged elsewhere.
describe('the folder holding an installed CLI', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'is reported only when this account cannot write to it',
    async () => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-ro-')))
      const bin = join(dir, 'bin')
      await mkdir(bin)
      try {
        expect(await unwritableInstallDirectory(join(bin, 'codex'))).toBeUndefined()
        await chmod(bin, 0o555)
        expect(await unwritableInstallDirectory(join(bin, 'codex'))).toBe(bin)
        // A mise or Volta shim resolves to the manager's own binary, wherever that is installed.
        expect(await unwritableInstallDirectory(join(bin, 'mise'))).toBeUndefined()
        expect(await unwritableInstallDirectory(join(bin, 'codex'), 'win32')).toBeUndefined()
      } finally {
        await chmod(bin, 0o755)
        await rm(dir, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'checks versions and bundles folders for a native macOS Claude .app bundle',
    async () => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-claude-app-')))
      const versions = join(dir, 'claude/versions')
      const bundles = join(versions, 'bundles')
      const macOsDir = join(bundles, '2.1.352@ab4ef419b2ae.54654170/claude.app/Contents/MacOS')
      const binary = join(macOsDir, 'claude')
      const otherMacOsDir = join(dir, 'Applications/claude.app/Contents/MacOS')
      const otherBinary = join(otherMacOsDir, 'claude')
      await mkdir(macOsDir, { recursive: true })
      await mkdir(otherMacOsDir, { recursive: true })
      try {
        await chmod(macOsDir, 0o555)
        await chmod(otherMacOsDir, 0o555)
        expect(await unwritableInstallDirectory(binary, 'darwin')).toBeUndefined()
        expect(await unwritableInstallDirectory(binary, 'linux')).toBe(macOsDir)
        expect(await unwritableInstallDirectory(otherBinary, 'darwin')).toBe(otherMacOsDir)
        await chmod(bundles, 0o555)
        expect(await unwritableInstallDirectory(binary, 'darwin')).toBe(bundles)
        await chmod(versions, 0o555)
        expect(await unwritableInstallDirectory(binary, 'darwin')).toBe(versions)
      } finally {
        await chmod(versions, 0o755)
        await chmod(bundles, 0o755)
        await chmod(macOsDir, 0o755)
        await chmod(otherMacOsDir, 0o755)
        await rm(dir, { recursive: true, force: true })
      }
    }
  )
})

// Each layout as its installer writes it, found through a real PATH.
describe.skipIf(process.platform === 'win32')('where an updater starts', () => {
  const PACKAGE = 'node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js'
  let dir: string
  async function link(target: string, at: string): Promise<void> {
    await mkdir(dirname(join(dir, at)), { recursive: true })
    await symlink(target, join(dir, at))
  }
  async function file(at: string, content = ''): Promise<void> {
    await mkdir(dirname(join(dir, at)), { recursive: true })
    await writeFile(join(dir, at), content, { mode: 0o755 })
  }
  beforeAll(async () => {
    const actual = await vi.importActual<{ resolveCliCommandAsync: (name: string) => unknown }>(
      '../../shared/shell/command-resolution/node-cli-command-async-resolution'
    )
    resolveCliCommandAsync.mockImplementation(actual.resolveCliCommandAsync)
    dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-links-')))
    for (const node of ['nvm', 'other']) {
      await file(`${node}/bin/node`)
      await file(`${node}/bin/npm`)
    }
    await link('../other/bin/node', 'only-node/node')
    await link('nvm', 'current-node')
    await link('../nvm/bin/node', 'own-node/node')
    await file('own-node/npm')
    await file('bun/bin/bun')
    await file('other-bun/bun')
    await file(`disk/node_modules/${PACKAGE.slice('node_modules/'.length)}`)
    await link('../../disk/node_modules', 'linked/lib/node_modules')
    await link(`../lib/${PACKAGE}`, 'linked/bin/omp')
    await link('../../linked/bin/omp', 'home/to-linked/omp')
    await file(`custom/lib/${PACKAGE}`)
    await link(`../lib/${PACKAGE}`, 'custom/bin/omp')
    await file(`nvm/lib/${PACKAGE}`)
    await link(`../lib/${PACKAGE}`, 'nvm/bin/omp')
    await link(join(dir, 'nvm/bin/omp'), 'home/.local/bin/omp')
    await link('../.local/bin/omp', 'home/two-links/omp')
    await link('../nvm/lib', 'home/node-lib')
    await link('../node-lib/../bin/omp', 'home/via-folder-link/omp')
    await link(join(dir, `nvm/lib/${PACKAGE}`), 'home/to-the-file/omp')
    await link('../to-the-file/omp', 'home/past-npm/omp')
    // Grok's npm package links its own command to the binary beside it.
    await file('grok/lib/node_modules/@xai-official/grok/bin/grok-native')
    await link('./grok-native', 'grok/lib/node_modules/@xai-official/grok/bin/grok')
    await link('../lib/node_modules/@xai-official/grok/bin/grok', 'grok/bin/omp')
    await file('grok/bin/node')
    await file('grok/bin/npm')
    // `npm i -g node` makes that package's folder npm's prefix.
    await file(`packed/lib/node_modules/node/lib/${PACKAGE}`)
    await link(`../lib/${PACKAGE}`, 'packed/lib/node_modules/node/bin/omp')
    await link('../../packed/lib/node_modules/node/bin/omp', 'home/to-packed/omp')
    await file(`bun/install/global/${PACKAGE}`)
    await link(`../install/global/${PACKAGE}`, 'bun/bin/omp')
    await link('../../bun/bin/omp', 'home/bin/omp')
    await link('../../custom/bin/omp', 'home/to-custom/omp')
    await file(`brew/Cellar/omp/1.0/libexec/lib/${PACKAGE}`)
    await link(`../lib/${PACKAGE}`, 'brew/Cellar/omp/1.0/libexec/bin/omp')
    await link('../libexec/bin/omp', 'brew/Cellar/omp/1.0/bin/omp')
    await link('../Cellar/omp/1.0/bin/omp', 'brew/bin/omp')
    await link(join(dir, 'brew/bin/omp'), 'home/brew-link/omp')
    await file(`brew/Cellar/pi/1.0/libexec/lib/${PACKAGE}`)
    await link(`../libexec/lib/${PACKAGE}`, 'brew/Cellar/pi/1.0/bin/omp')
    await link('../Cellar/pi/1.0', 'brew/opt/pi')
    await link('../opt/pi/bin/omp', 'brew/pi-bin/omp')
    await file(`nix/store/abc-omp/lib/${PACKAGE}`)
    await link(`../lib/${PACKAGE}`, 'nix/store/abc-omp/bin/omp')
    await link(join(dir, 'nix/store/abc-omp/bin/omp'), 'nix/profile/bin/omp')
    await file(`yarn/global/${PACKAGE}`)
    await link('../@oh-my-pi/pi-coding-agent/dist/cli.js', 'yarn/global/node_modules/.bin/omp')
    await link('../global/node_modules/.bin/omp', 'yarn/bin/omp')
    await file('native/versions/19.7.0')
    await link('../versions/19.7.0', 'native/bin/omp')
    await link(join(dir, 'native/bin/omp'), 'home/native-link/omp')
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  it('keeps a linked desktop Codex off the standalone release before and after caching it', async () => {
    const { checkAgentCliUpdates } = await import('./agent-cli-update-service')
    const bundled = 'ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
    const standalone = 'packages/standalone/releases/0.178.0-alpha.5/codex'
    const script = '#!/bin/sh\necho codex-cli 0.178.0-alpha.5\n'
    await file(bundled, script)
    await file(standalone, script)
    await link(join(dir, bundled), 'bin/codex')
    const model = { id: 'next', name: 'Next', minVersion: '0.179.0' }
    fetchMock.mockImplementation(async (url: string) =>
      Response.json(
        url === 'https://api.github.com/repos/openai/codex/releases/latest'
          ? { tag_name: 'rust-v0.179.0' }
          : { models: [{ agent: 'codex', ...model }] }
      )
    )

    launchEnv.PATH = join(dir, 'bin')
    const desktop = await checkAgentCliUpdates({}, ['codex'])
    expect(desktop).toMatchObject({
      updates: [],
      channelLags: [{ agent: 'codex', installedVersion: '0.178.0-alpha.5', models: [model] }]
    })
    launchEnv.PATH = dirname(join(dir, standalone))
    expect(await checkAgentCliUpdates({}, ['codex'])).toMatchObject({
      updates: [{ agent: 'codex', latestVersion: '0.179.0', runnable: true }]
    })
    launchEnv.PATH = join(dir, 'bin')
    expect(await checkAgentCliUpdates({}, ['codex'])).toEqual(desktop)
  })

  const OTHER = 'other/bin'
  it.each([
    ["npm's link", ['nvm/bin', OTHER], 'nvm/bin', false],
    ["npm's link, behind another Node", [OTHER, 'nvm/bin'], 'nvm/bin', true],
    ["npm's link, behind another Node's node alone", ['only-node', 'nvm/bin'], 'nvm/bin', true],
    ["npm's link, behind a link to its own Node", ['own-node', 'nvm/bin'], 'nvm/bin', false],
    ["npm's link, in a linked Node folder", ['current-node/bin', 'nvm/bin'], null, false],
    [
      "npm's link to a package's own link, behind another Node",
      [OTHER, 'grok/bin'],
      'grok/bin',
      true
    ],
    [
      "the user's link to the npm link of a Node that npm installed",
      ['home/to-packed'],
      'packed/lib/node_modules/node/bin',
      true
    ],
    ["npm's link in a custom prefix", [OTHER, 'custom/bin'], 'custom/bin', false],
    ["bun's link", [OTHER, 'bun/bin'], 'bun/bin', false],
    ["bun's link, behind another bun", ['other-bun', 'bun/bin'], 'bun/bin', false],
    ["the user's link to a linked package folder", ['home/to-linked'], 'linked/bin', true],
    ["the user's link to npm's link", ['home/.local/bin', 'nvm/bin'], 'nvm/bin', true],
    ["the user's link to bun's link", ['home/bin', 'bun/bin'], 'bun/bin', true],
    ["the user's link to a custom prefix", ['home/to-custom', 'custom/bin'], 'custom/bin', true],
    ["the user's link to their link to npm's link", ['home/two-links'], 'nvm/bin', true],
    ["the user's link out of a linked folder", ['home/via-folder-link'], 'nvm/bin', true],
    ["the user's link straight to the package file", ['home/to-the-file'], null, false],
    ["the user's two links past npm's link", ['home/past-npm'], null, false],
    ["Homebrew's link to a keg's npm link", ['brew/bin'], null, false],
    ["the user's link to Homebrew's link", ['home/brew-link'], null, false],
    ["Homebrew's link through opt/ into the package", ['brew/pi-bin'], null, false],
    ["a Nix profile's link to the store's npm link", ['nix/profile/bin'], null, false],
    ["Yarn's link to its .bin link", ['yarn/bin'], null, false],
    ["the user's link to an installer's link", ['home/native-link'], null, false]
  ])('%s', async (_layout, path, startsIn, folderFirst) => {
    launchEnv.PATH = path.map((folder) => join(dir, folder)).join(':')
    const start = join(dir, startsIn ?? path[0])
    const cli = await findOwnAgentCli('omp', {})
    expect(cli && (await agentCliUpdaterLaunch('omp', cli))).toEqual({
      program: join(start, 'omp'),
      env: { PATH: folderFirst ? `${start}:${launchEnv.PATH}` : launchEnv.PATH }
    })
  })

  it('populates packageManager.packageRoot when lib/node_modules is symlinked to another store', async () => {
    launchEnv.PATH = join(dir, 'home/to-linked')
    const cli = await findOwnAgentCli('omp', {})
    expect(cli?.packageManager?.folder).toBe(join(dir, 'linked/bin'))
    expect(cli?.packageManager?.packageRoot).toBe(join(dir, 'disk/node_modules'))
  })
})

// Store paths linked as home-manager, nix-darwin and Nix link them, found through a real PATH.
describe.skipIf(process.platform === 'win32')('a CLI in the Nix store', () => {
  const PACKAGE = 'nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-omp-1.0.0/bin'
  const HOME_MANAGER = 'nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-home-manager-path'
  const ENVIRONMENT = 'nix/store/cccccccccccccccccccccccccccccccc-user-environment'
  const DARWIN_ETC = 'nix/store/dddddddddddddddddddddddddddddddd-etc'
  const DARWIN_ENVIRONMENT = 'nix/store/ffffffffffffffffffffffffffffffff-user-environment'
  const PROFILE = 'nix/store/gggggggggggggggggggggggggggggggg-profile'
  let dir: string
  async function link(target: string, at: string): Promise<void> {
    await mkdir(dirname(join(dir, at)), { recursive: true })
    await symlink(target, join(dir, at))
  }
  beforeAll(async () => {
    const actual = await vi.importActual<{ resolveCliCommandAsync: (name: string) => unknown }>(
      '../../shared/shell/command-resolution/node-cli-command-async-resolution'
    )
    resolveCliCommandAsync.mockImplementation(actual.resolveCliCommandAsync)
    dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-nix-')))
    await mkdir(join(dir, PACKAGE), { recursive: true })
    await writeFile(join(dir, PACKAGE, 'omp'), '', { mode: 0o555 })
    await link(join(dir, PACKAGE, 'omp'), `${HOME_MANAGER}/bin/omp`)
    // Standalone home-manager: its packages alone in the user's profile, which links their bin/.
    await link(join(dir, HOME_MANAGER, 'bin'), `${ENVIRONMENT}/bin`)
    await link(join(dir, ENVIRONMENT), 'home/.local/state/nix/profiles/profile-12-link')
    await link('profile-12-link', 'home/.local/state/nix/profiles/profile')
    await link(join(dir, 'home/.local/state/nix/profiles/profile'), 'home/.nix-profile')
    // home-manager as a nix-darwin module, whose profile is the same file only past macOS's /etc
    // link; the user's own link to the store comes first on PATH.
    await link('private/etc', 'etc')
    await link(join(dir, 'etc/static/profiles/per-user/me'), 'private/etc/profiles/per-user/me')
    await link(join(dir, DARWIN_ETC, 'etc'), 'private/etc/static')
    await link(join(dir, DARWIN_ENVIRONMENT), `${DARWIN_ETC}/etc/profiles/per-user/me`)
    await link(join(dir, HOME_MANAGER, 'bin/omp'), `${DARWIN_ENVIRONMENT}/bin/omp`)
    await link(join(dir, PACKAGE, 'omp'), 'home/.local/bin/omp')
    // `nix profile install` links the package itself.
    await link(join(dir, PACKAGE, 'omp'), `${PROFILE}/bin/omp`)
    await link(join(dir, PROFILE), 'home/.local/state/nix/profiles/imperative')
  })
  afterAll(async () => {
    launchEnv.PATH = ''
    await rm(dir, { recursive: true, force: true })
  })
  beforeEach(() => {
    invalidateAgentCliReleaseCache()
    fetchMock.mockReset()
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ version: '9.9.9' }), { status: 200 })
    )
  })

  // Only a configuration's rebuild moves what its profile holds, so the installed release is latest.
  it.each([
    ["home-manager's profile", ['home/.nix-profile/bin'], '1.0.0'],
    [
      "a link to the file nix-darwin's user profile holds",
      ['home/.local/bin', 'etc/profiles/per-user/me/bin'],
      '1.0.0'
    ],
    ['a `nix profile` install', ['home/.local/state/nix/profiles/imperative/bin'], '9.9.9']
  ])('%s', async (_layout, path, latest) => {
    launchEnv.PATH = path.map((folder) => join(dir, folder)).join(':')
    const cli = await findOwnAgentCli('omp', {})
    expect(cli?.program).toBe(join(dir, path[0], 'omp'))
    expect(cli && (await latestReleaseFor('omp', cli, '1.0.0'))).toBe(latest)
  })
})

it('gates dsh updatePlan and pins detected npm/bun prefixes', () => {
  const pkg = '@deepseek-ai/dsh@latest'
  const dsh = 'node_modules/@deepseek-ai/dsh/bin/dsh'
  const v = { command: 'dsh', env: {}, version: { prefixArgs: [], env: {} } }
  const b = { program: '/custom/bin/dsh', realPath: `/custom/lib/${dsh}`, ...v }
  const r = (c: Parameters<typeof updatePlan>[1], s?: 'win32') => updatePlan('dsh', c, '0.2.2', s)
  const f = { commandOnPath: true, managerOnPath: true }
  const pm = (kind: 'npm' | 'bun', link: string) => ({ kind, link, ...f })
  const npm = pm('npm', '/custom/bin/dsh')
  const a = (p: string) => ['install', '-g', '--prefix', p, pkg]
  const np = (p: string) => ({ runnable: true, runner: 'npm', prefix: p, args: a(p) })
  const no = (command: string) => ({ runnable: false, command })
  const bun = { program: '/custom/bun/bin/dsh', realPath: `/custom/bun/install/global/${dsh}` }
  const bp = { runnable: true, runner: 'bun', prefix: '/custom/bun', args: ['add', '-g', pkg] }
  const w = 'C:\\Users\\a\\AppData\\Roaming\\npm'
  const wc = { ...b, program: `${w}\\dsh.cmd`, realPath: `${w}\\${dsh.replaceAll('/', '\\')}.js` }
  const ro = { runnable: false, message: expect.stringContaining('/ro') }
  const m = { candidateVersion: async () => '0.2.3', upgradeCommand: `volta install ${pkg}` }
  expect([r({ ...b, packageManager: npm }), r(wc, 'win32')]).toEqual([np('/custom'), np(w)])
  expect(r({ ...b, ...bun, packageManager: pm('bun', bun.program) })).toEqual(bp)
  expect(r({ ...b, packageManager: npm, unwritableDirectory: '/ro' })).toMatchObject(ro)
  expect(r({ ...b, packageManager: npm, managedPackage: m })).toEqual(no(m.upgradeCommand))
  expect(r({ ...b, program: '/r/node_modules/.bin/dsh' })).toEqual(no(`npm install -g ${pkg}`))
})

it.skipIf(process.platform === 'win32')(
  'resolves symlinked bin directories to the actual owning prefix for dsh updatePlan',
  async () => {
    const actual = await vi.importActual<{ resolveCliCommandAsync: (name: string) => unknown }>(
      '../../shared/shell/command-resolution/node-cli-command-async-resolution'
    )
    resolveCliCommandAsync.mockImplementation(actual.resolveCliCommandAsync)
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-symbin-')))
    const savedPath = launchEnv.PATH
    try {
      const actualRoot = join(dir, 'actual')
      const actualBin = join(actualRoot, 'bin')
      const dshFile = join(actualRoot, 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'bin', 'dsh')
      const aliasRoot = join(dir, 'alias')
      const aliasBin = join(aliasRoot, 'bin')
      await mkdir(actualBin, { recursive: true })
      await mkdir(dirname(dshFile), { recursive: true })
      await mkdir(aliasRoot, { recursive: true })
      await writeFile(dshFile, '', { mode: 0o755 })
      await symlink('../lib/node_modules/@deepseek-ai/dsh/bin/dsh', join(actualBin, 'dsh'))
      await symlink(actualBin, aliasBin)

      launchEnv.PATH = aliasBin
      const cli = await findOwnAgentCli('dsh', {})
      expect(cli?.packageManager?.folder).toBe(actualBin)
      expect(cli && updatePlan('dsh', cli, '0.2.2')).toEqual({
        runnable: true,
        runner: 'npm',
        prefix: actualRoot,
        args: ['install', '-g', '--prefix', actualRoot, '@deepseek-ai/dsh@latest']
      })
    } finally {
      launchEnv.PATH = savedPath
      await rm(dir, { recursive: true, force: true })
    }
  }
)
