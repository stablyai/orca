import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  REAL_CODEX_CMD,
  REAL_VOLTA_CMD
} from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

const { resolveCliCommandAsync, launchEnv } = vi.hoisted(() => ({
  resolveCliCommandAsync: vi.fn(),
  launchEnv: { PATH: '' }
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

import { findOwnAgentCli } from './agent-cli-own-install'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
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
describe('a Volta shim on PATH', () => {
  let dir: string
  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-volta-')))
    await mkdir(join(dir, 'Volta', 'bin'), { recursive: true })
    await writeFile(join(dir, 'Volta', 'bin', 'codex.cmd'), REAL_VOLTA_CMD)
    await mkdir(join(dir, '.volta', 'bin'), { recursive: true })
    await writeFile(join(dir, '.volta', 'bin', 'volta-shim'), '')
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  async function codexPlan(shim: string) {
    resolveCliCommandAsync.mockResolvedValue(shim)
    const cli = await findOwnAgentCli('codex', {})
    return cli && agentCliUpdateDefinition('codex').plan('0.177.3', cli.realPath)
  }
  const VOLTA_PLAN = { runnable: false, command: 'volta install @openai/codex@latest' }

  it('a Windows .cmd shim updates through Volta', async () => {
    expect(await codexPlan(join(dir, 'Volta', 'bin', 'codex.cmd'))).toEqual(VOLTA_PLAN)
  })

  it.skipIf(process.platform === 'win32')('a volta-shim link updates through Volta', async () => {
    const shim = join(dir, '.volta', 'bin', 'codex')
    await symlink(join(dir, '.volta', 'bin', 'volta-shim'), shim)
    expect(await codexPlan(shim)).toEqual(VOLTA_PLAN)
  })
})

// Each layout as its installer writes it, found through a real PATH.
describe.skipIf(process.platform === 'win32')('where an updater starts', () => {
  const PACKAGE = 'node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js'
  let dir: string
  async function link(target: string, at: string): Promise<void> {
    await mkdir(dirname(join(dir, at)), { recursive: true })
    await symlink(target, join(dir, at))
  }
  async function file(at: string): Promise<void> {
    await mkdir(dirname(join(dir, at)), { recursive: true })
    await writeFile(join(dir, at), '', { mode: 0o755 })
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

  const OTHER = 'other/bin'
  it.each([
    ["npm's link", ['nvm/bin', OTHER], 'nvm/bin', false],
    ["npm's link, behind another Node", [OTHER, 'nvm/bin'], 'nvm/bin', true],
    ["npm's link, behind another Node's node alone", ['only-node', 'nvm/bin'], 'nvm/bin', true],
    ["npm's link, behind a link to its own Node", ['own-node', 'nvm/bin'], 'nvm/bin', false],
    ["npm's link, in a linked Node folder", ['current-node/bin', 'nvm/bin'], null, false],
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
    expect(cli && agentCliUpdaterLaunch('omp', cli)).toEqual({
      program: join(start, 'omp'),
      env: { PATH: folderFirst ? `${start}:${launchEnv.PATH}` : launchEnv.PATH }
    })
  })
})
