import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { REAL_CODEX_CMD } from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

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

import { findOwnAgentCli } from './agent-cli-own-install'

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
