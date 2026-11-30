import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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

import { npmPackageInstall, findOwnAgentCli } from './agent-cli-own-install'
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

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

async function stagedInstall(segments: readonly string[], manifestName: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
  temporaryDirectories.push(root)
  const packageRoot = join(root, 'node_modules', ...segments)
  await mkdir(join(packageRoot, 'bin'), { recursive: true })
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: manifestName }))
  return join(packageRoot, 'bin', 'codex.js')
}

describe('npm global install detection', () => {
  it('resolves a scoped package from the segments inside its global node_modules boundary', async () => {
    const binary = await stagedInstall(['@openai', 'codex'], '@openai/codex')
    await expect(npmPackageInstall(binary, 'linux')).resolves.toEqual({
      packageName: '@openai/codex',
      directory: expect.any(String),
      writable: true
    })
  })

  it('keeps the outer package of a nested platform package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
    temporaryDirectories.push(root)
    const packageRoot = join(root, 'node_modules', '@openai', 'codex')
    await mkdir(join(packageRoot, 'node_modules', '@openai', 'codex-linux-x64', 'bin'), {
      recursive: true
    })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@openai/codex' }))
    await writeFile(
      join(packageRoot, 'node_modules', '@openai', 'codex-linux-x64', 'package.json'),
      JSON.stringify({ name: '@openai/codex-linux-x64' })
    )
    const binary = join(
      packageRoot,
      'node_modules',
      '@openai',
      'codex-linux-x64',
      'bin',
      'codex.js'
    )
    await expect(npmPackageInstall(binary, 'linux')).resolves.toEqual({
      packageName: '@openai/codex',
      directory: expect.any(String),
      writable: true
    })
  })

  it('does not classify a hoisted platform package, whose owner the path alone cannot name', async () => {
    const binary = await stagedInstall(['@openai', 'codex-linux-x64'], '@openai/codex-linux-x64')
    await expect(npmPackageInstall(binary, 'linux')).resolves.toBeUndefined()
  })

  it('plans the stripped owner of a hoisted platform package when it is installed beside it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
    temporaryDirectories.push(root)
    const variantRoot = join(root, 'node_modules', '@openai', 'codex-linux-x64')
    const ownerRoot = join(root, 'node_modules', '@openai', 'codex')
    await mkdir(join(variantRoot, 'bin'), { recursive: true })
    await mkdir(ownerRoot, { recursive: true })
    await writeFile(
      join(variantRoot, 'package.json'),
      JSON.stringify({ name: '@openai/codex-linux-x64' })
    )
    await writeFile(join(ownerRoot, 'package.json'), JSON.stringify({ name: '@openai/codex' }))
    await expect(npmPackageInstall(join(variantRoot, 'bin', 'codex.js'), 'linux')).resolves.toEqual(
      {
        packageName: '@openai/codex',
        directory: expect.any(String),
        writable: true
      }
    )
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'probes the prefix bin of a lib-shaped prefix, which npm relinks on install',
    async () => {
      const prefix = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
      temporaryDirectories.push(prefix)
      const packageDirectory = join(prefix, 'lib', 'node_modules', '@openai', 'codex')
      await mkdir(join(packageDirectory, 'bin'), { recursive: true })
      await mkdir(join(prefix, 'bin'), { recursive: true })
      await writeFile(
        join(packageDirectory, 'package.json'),
        JSON.stringify({ name: '@openai/codex' })
      )
      await chmod(join(prefix, 'bin'), 0o555)
      try {
        await expect(
          npmPackageInstall(join(packageDirectory, 'bin', 'codex.js'), 'linux')
        ).resolves.toEqual({
          packageName: '@openai/codex',
          directory: expect.any(String),
          writable: false
        })
      } finally {
        await chmod(join(prefix, 'bin'), 0o755)
      }
    }
  )

  it('does not classify a directory whose manifest disagrees with its install path', async () => {
    const binary = await stagedInstall(['@openai', 'codex'], '@other/pkg')
    await expect(npmPackageInstall(binary, 'linux')).resolves.toBeUndefined()
  })

  it('does not classify standalone binaries as npm global packages', async () => {
    await expect(npmPackageInstall(join(tmpdir(), 'grok'), 'linux')).resolves.toBeUndefined()
  })

  it('does not classify on Windows, where the shim lives in the prefix root', async () => {
    const binary = await stagedInstall(['@openai', 'codex'], '@openai/codex')
    await expect(npmPackageInstall(binary, 'win32')).resolves.toBeUndefined()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports an install behind a directory it cannot write, even when node_modules itself is writable',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-agent-cli-'))
      temporaryDirectories.push(root)
      const scope = join(root, 'node_modules', '@openai')
      const packageDirectory = join(scope, 'codex')
      await mkdir(join(packageDirectory, 'bin'), { recursive: true })
      await writeFile(
        join(packageDirectory, 'package.json'),
        JSON.stringify({ name: '@openai/codex' })
      )
      await chmod(scope, 0o555)
      try {
        await expect(
          npmPackageInstall(join(packageDirectory, 'bin', 'codex.js'), 'linux')
        ).resolves.toEqual({
          packageName: '@openai/codex',
          directory: expect.any(String),
          writable: false
        })
      } finally {
        await chmod(scope, 0o755)
      }
    }
  )
})
