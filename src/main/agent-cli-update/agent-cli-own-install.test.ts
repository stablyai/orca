import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REAL_CODEX_CMD,
  REAL_VOLTA_CMD
} from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

const { resolveCliCommandAsync, launchEnv } = vi.hoisted(() => {
  const launchEnv: Record<string, string> = { PATH: '' }
  return { resolveCliCommandAsync: vi.fn(), launchEnv }
})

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
vi.mock('./agent-cli-system-package', () => ({ systemPackageFor: async () => null }))

import { findOwnAgentCli, unwritableInstallDirectory } from './agent-cli-own-install'
import { latestReleaseFor, updatePlan } from './agent-cli-update-plan'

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
      await answer(
        'ls.out',
        JSON.stringify({
          'npm:@openai/codex': [
            {
              version: '0.177.4',
              requested_version: 'latest',
              install_path: join(dir, 'installs/npm-openai-codex/0.177.4'),
              active: true
            }
          ]
        })
      )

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
    await answer(
      'ls.out',
      JSON.stringify({
        'npm:@openai/codex': [
          {
            version: '0.177.4',
            requested_version: 'latest',
            install_path: join(dir, 'installs/npm-openai-codex/0.177.4'),
            active: true
          }
        ]
      })
    )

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
      await answer(
        'ls.out',
        JSON.stringify({
          grok: [
            {
              version: '1.0.0',
              requested_version: 'latest',
              install_path: oldInstallLink,
              active: true
            }
          ]
        })
      )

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
      await answer(
        'ls.out',
        JSON.stringify({
          grok: [
            {
              version: '1.0.1',
              requested_version: 'latest',
              install_path: newInstallLink,
              active: true
            }
          ]
        })
      )

      const next = await findOwnAgentCli('grok', {})
      expect(next?.realPath).toBe(newTarball)
      expect(next?.managedPackage?.installedVersion).toBe('1.0.1')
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
})
