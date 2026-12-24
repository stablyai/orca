import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REAL_CODEX_CMD } from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

const { fetchMock, launchEnv, nodeVersion, resolveCliCommandAsync } = vi.hoisted(() => {
  const launchEnv: Record<string, string> = {}
  return {
    fetchMock: vi.fn(),
    launchEnv,
    nodeVersion: vi.fn(),
    resolveCliCommandAsync: vi.fn()
  }
})

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: fetchMock }) }))
vi.mock('../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync
}))
vi.mock('../agent-launch/preflight/agent-cli-version-probe', () => ({
  readAgentCliVersion: async ({ program }: { program: string }) => ({
    version: nodeVersion(program)
  })
}))
vi.mock('../runtime/agent-session/launch/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: async () => launchEnv
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(tmpdir(), 'orca-profile')
}))
vi.mock('../acp/launch/acp-launch-registry', () => ({ acpLaunchSpecFor: () => null }))
vi.mock('./agent-cli-system-package', () => ({
  systemPackageFor: async () => null,
  invalidateSystemPackages: () => {}
}))

import { invalidateAgentCliReleaseCache } from './agent-cli-latest-release'
import { findOwnAgentCli } from './agent-cli-own-install'
import { latestReleaseFor, updatePlan } from './agent-cli-update-plan'
import { agentCliUpdateCommand } from './agent-cli-updater-environment'

const DSH_CMD = REAL_CODEX_CMD.replaceAll(
  '@openai\\codex\\bin\\codex.js',
  '@deepseek-ai\\dsh\\lib\\bin.js'
)

let root: string
let prefix: string
let otherNpm: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-npm-target-')))
  prefix = join(root, 'First Last', 'npm')
  otherNpm = join(root, 'nodejs')
  await mkdir(prefix, { recursive: true })
  await mkdir(otherNpm)
  await writeFile(join(prefix, 'dsh.cmd'), DSH_CMD)
  await writeFile(join(otherNpm, 'npm.cmd'), '')
  launchEnv.PATH = [otherNpm, prefix].join(delimiter)
  resolveCliCommandAsync.mockImplementation(async (name: string, { pathEnv = '' }) =>
    name === 'dsh'
      ? join(prefix, 'dsh.cmd')
      : (String(pathEnv)
          .split(delimiter)
          .map((folder) => join(folder, name))
          .find((file) => existsSync(file)) ?? name)
  )
})
afterEach(() => rm(root, { recursive: true, force: true }))

async function findDsh() {
  const cli = await findOwnAgentCli('dsh', {})
  if (!cli) {
    throw new Error('dsh not found')
  }
  return cli
}

describe('the npm command shown for a Windows shim', () => {
  const shown = async () => {
    const cli = await findDsh()
    return agentCliUpdateCommand(cli, updatePlan('dsh', cli, '0.2.2-rc.5'))
  }

  it('names the prefix that holds the shim and its package', async () => {
    expect(await shown()).toBe(
      `npm install -g --prefix "${win32.dirname(join(prefix, 'dsh.cmd'))}" @deepseek-ai/dsh@latest`
    )
  })

  it('names none for a package outside the shim folder', async () => {
    await writeFile(
      join(prefix, 'dsh.cmd'),
      DSH_CMD.replaceAll('%dp0%\\node_modules', '%dp0%\\..\\node_modules')
    )
    expect((await findDsh()).realPath).toMatch(/node_modules\\@deepseek-ai\\dsh\\lib\\bin\.js$/)
    expect(await shown()).toBe('npm install -g @deepseek-ai/dsh@latest')
  })
})

describe('a release whose engines.node excludes the Node that runs the CLI', () => {
  let installedFile: string
  const offered = async (engines: unknown) => {
    invalidateAgentCliReleaseCache()
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ version: '0.3.0-rc.4', engines }))
    )
    return latestReleaseFor('dsh', { ...(await findDsh()), realPath: installedFile }, '0.2.2-rc.5')
  }
  const range = { node: '^24.22.3 || >=26.13.1' }

  beforeEach(async () => {
    installedFile = join(prefix, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    await mkdir(dirname(installedFile), { recursive: true })
    await writeFile(installedFile, '#!/usr/bin/env node\n')
    await writeFile(join(prefix, 'node'), '')
    await writeFile(join(otherNpm, 'node'), '')
  })

  it.each([
    ['24.16.0', null],
    ['22.17.1', null],
    ['24.22.3', '0.3.0-rc.4'],
    [null, '0.3.0-rc.4']
  ])('on Node %s offers %s', async (version, latest) => {
    nodeVersion.mockReturnValue(version)
    expect(await offered(range)).toBe(latest)
  })

  it('asks the Node beside the shim before the one on PATH', async () => {
    nodeVersion.mockImplementation((node) =>
      node === join(prefix, 'node') ? '24.22.3' : '22.17.1'
    )
    expect(await offered(range)).toBe('0.3.0-rc.4')
    await rm(join(prefix, 'node'))
    expect(await offered(range)).toBeNull()
  })

  it.each(['#!/usr/bin/env bun\n', '\x7fELF /node '])(
    'is offered when the installed file starts with %j',
    async (contents) => {
      nodeVersion.mockReturnValue('22.17.1')
      await writeFile(installedFile, contents)
      expect(await offered(range)).toBe('0.3.0-rc.4')
    }
  )

  it.each([[undefined], [['node >= 99']], [{ node: 'not a range' }]])(
    'is offered when engines is %j',
    async (engines) => {
      nodeVersion.mockReturnValue('22.17.1')
      expect(await offered(engines)).toBe('0.3.0-rc.4')
    }
  )
})
