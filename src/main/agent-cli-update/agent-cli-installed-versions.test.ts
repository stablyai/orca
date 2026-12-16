import { spawnSync } from 'node:child_process'
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ PATH: '' }))
const wslCalls = vi.hoisted((): { distro?: string }[] => [])

vi.mock('../runtime/agent-session/launch/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: async () => ({ ...env })
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(tmpdir(), 'orca-profile')
}))
// Antigravity's chats run the stock `agy` whatever the Command setting says.
vi.mock('../acp/launch/acp-launch-registry', () => ({
  acpLaunchSpecFor: (agent: string) =>
    agent === 'antigravity'
      ? { command: 'agy', ignoreAgentCommandSetting: true, installDirectories: () => [] }
      : null
}))
vi.mock('../wsl/discovery/wsl-background-exec-gate', () => ({
  assertWslDistroRunningForExec: async () => {}
}))
// The guest's sh runs the batched script here, against this machine's PATH.
vi.mock('../wsl/execution/wsl-runner', () => ({
  runWslProcess: async ({ script, distro }: { script: string; distro?: string }) => {
    wslCalls.push({ distro })
    const result = spawnSync('sh', ['-c', script], { env: { ...env }, encoding: 'utf8' })
    return { stdout: result.stdout, stderr: result.stderr, code: result.status, timedOut: false }
  }
}))

import { readInstalledAgentVersions as readAll } from './agent-cli-installed-versions'

const readInstalledAgentVersions = async (
  ...args: Parameters<typeof readAll>
): Promise<Record<string, string>> => (await readAll(...args)).versions

describe.skipIf(process.platform === 'win32')('installed agent versions', () => {
  let dir: string
  const cli = async (name: string, body: string): Promise<string> => {
    const file = join(dir, name)
    await writeFile(file, `#!/bin/sh\n${body}\n`)
    await chmod(file, 0o755)
    return file
  }

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-installed-versions-')))
    env.PATH = `${dir}:/usr/bin:/bin`
    await cli('claude', 'echo "2.1.12 (Claude Code)"')
    await cli('amp', 'echo "no version here"')
    await cli('goose', 'exit 3')
    // Only the documented `qoder` alias, not the primary `qodercli`.
    await cli('qoder', 'echo "qoder 0.9.4"')
    await cli('agy', 'echo "antigravity 1.0.0"')
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  it('reads each CLI, including alias-only installs, and leaves out those it cannot read', async () => {
    expect(
      await readInstalledAgentVersions(['claude', 'qoder', 'amp', 'goose', 'gemini', 'nope'], {})
    ).toEqual({ claude: '2.1.12', qoder: '0.9.4' })
  })

  it('tells a CLI that is not there from one that did not answer', async () => {
    expect(await readAll(['amp', 'goose', 'gemini'], {})).toEqual({
      versions: {},
      missing: ['gemini']
    })
  })

  it("reads with the agent's own parser where it has one", async () => {
    await cli('codex', 'echo "WARNING: node 18.0.0 is old"; echo "codex-cli 0.40.0"')
    expect(await readInstalledAgentVersions(['codex'], {})).toEqual({ codex: '0.40.0' })
  })

  it('keeps an unchanged CLI’s version until it changes or a fresh read', async () => {
    const said = join(dir, 'aider-says')
    await writeFile(said, '0.86.1')
    await cli('aider', `echo "aider $(cat "${said}")"`)
    expect(await readInstalledAgentVersions(['aider'], {})).toEqual({ aider: '0.86.1' })

    // The installed file is unchanged, so the remembered answer stands.
    await writeFile(said, '0.86.2')
    expect(await readInstalledAgentVersions(['aider'], {})).toEqual({ aider: '0.86.1' })
    expect(await readInstalledAgentVersions(['aider'], {}, { fresh: true })).toEqual({
      aider: '0.86.2'
    })

    await cli('aider', 'echo "aider 0.87.0 (upgraded)"')
    expect(await readInstalledAgentVersions(['aider'], {})).toEqual({ aider: '0.87.0' })
  })

  it('reads the Command override, not the CLI on PATH, even for agents whose chats ignore it', async () => {
    const wrapper = await cli('my-claude', 'echo "claude 2.2.0"')
    const agy = await cli('my-agy', 'echo "antigravity 1.3.0"')
    expect(
      await readInstalledAgentVersions(['claude', 'antigravity', 'qoder'], {
        agentCmdOverrides: {
          claude: `${wrapper} --model x`,
          antigravity: agy,
          qoder: join(dir, 'missing')
        }
      })
    ).toEqual({ claude: '2.2.0', antigravity: '1.3.0' })
  })

  it('reads disabled agents, which Settings still lists', async () => {
    expect(await readInstalledAgentVersions(['claude'], { disabledTuiAgents: ['claude'] })).toEqual(
      { claude: '2.1.12' }
    )
  })

  it('reads a WSL distro in one guest script, by alias and override', async () => {
    const wrapper = await cli('wsl-amp', 'echo "amp v0.0.17"')
    expect(
      await readInstalledAgentVersions(
        ['claude', 'qoder', 'amp', 'goose', 'gemini'],
        { agentCmdOverrides: { amp: wrapper } },
        { wsl: { distro: 'Ubuntu' } }
      )
    ).toEqual({ claude: '2.1.12', qoder: '0.9.4', amp: '0.0.17' })
    expect(wslCalls.at(-1)?.distro).toBe('Ubuntu')
  })
})
