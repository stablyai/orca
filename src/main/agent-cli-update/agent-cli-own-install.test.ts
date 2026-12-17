import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  REAL_CODEX_CMD,
  REAL_VOLTA_CMD
} from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

const { resolveCliCommandAsync } = vi.hoisted(() => ({ resolveCliCommandAsync: vi.fn() }))

vi.mock('../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync
}))
vi.mock('../runtime/agent-session/launch/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: async () => ({ PATH: '' })
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(tmpdir(), 'orca-profile')
}))
vi.mock('../acp/launch/acp-launch-registry', () => ({ acpLaunchSpecFor: () => null }))
// The host's package managers are not part of these cases.
vi.mock('./agent-cli-system-package', () => ({ systemPackageFor: async () => null }))

import { findOwnAgentCli, unwritableInstallDirectory } from './agent-cli-own-install'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'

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
