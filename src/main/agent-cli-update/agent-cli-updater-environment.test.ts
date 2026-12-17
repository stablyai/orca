import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentCliUpdaterEnvironment } from './agent-cli-updater-environment'

const NPM_CODEX = '/home/dev/.npm-global/lib/node_modules/@openai/codex/bin/codex.js'

describe('agentCliUpdaterEnvironment', () => {
  it('puts System32 ahead of Git for Windows tools on Windows, once', async () => {
    const env = {
      SystemRoot: 'C:\\Windows',
      Path: 'C:\\Program Files\\Git\\usr\\bin;"C:\\WINDOWS\\system32\\";C:\\tools'
    }
    const result = await agentCliUpdaterEnvironment('codex', { env, realPath: NPM_CODEX }, 'win32')
    expect(result.Path).toBe('C:\\Windows\\System32;C:\\Program Files\\Git\\usr\\bin;C:\\tools')
  })

  it('keeps the PATH key casing and the order of the other entries', async () => {
    const env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\b;C:\\a;C:\\Program Files\\Git\\usr\\bin' }
    const result = await agentCliUpdaterEnvironment('codex', { env, realPath: NPM_CODEX }, 'win32')
    expect(Object.keys(result)).toEqual(['SystemRoot', 'PATH'])
    expect(result.PATH).toBe('C:\\Windows\\System32;C:\\b;C:\\a;C:\\Program Files\\Git\\usr\\bin')
  })

  it("leaves other agents' updater PATH alone so Git's bash stays ahead of System32's", async () => {
    const env = {
      SystemRoot: 'C:\\Windows',
      Path: 'C:\\Program Files\\Git\\bin;C:\\Windows\\System32'
    }
    const cli = { env, realPath: 'C:\\Users\\dev\\AppData\\Roaming\\npm\\opencode.cmd' }
    expect(await agentCliUpdaterEnvironment('opencode', cli, 'win32')).toBe(env)
  })

  it.each<{
    name: string
    platform: NodeJS.Platform
    env: Record<string, string>
    realPath: string
    home: string
  }>([
    {
      name: "none set, installed into Orca's runtime home",
      platform: 'linux',
      env: { HOME: '/home/dev' },
      realPath:
        '/home/dev/.config/orca/codex-runtime-home/home/packages/standalone/releases/0.177.4-x86_64-unknown-linux-musl/bin/codex',
      home: '/home/dev/.config/orca/codex-runtime-home/home'
    },
    {
      name: "another home set, installed into the user's own (pre-package layout)",
      platform: 'darwin',
      env: { HOME: '/Users/dev', CODEX_HOME: '/Users/dev/work-codex' },
      realPath: '/Users/dev/.codex/packages/standalone/releases/0.130.0-aarch64-apple-darwin/codex',
      home: '/Users/dev/.codex'
    },
    {
      name: 'Windows, replacing the other home under any spelling of its name',
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows', Path: 'C:\\tools', Codex_Home: 'D:\\work-codex' },
      realPath:
        'C:\\Users\\dev\\AppData\\Roaming\\orca\\codex-runtime-home\\home\\packages\\standalone\\releases\\0.177.4-x86_64-pc-windows-msvc\\bin\\codex.exe',
      home: 'C:\\Users\\dev\\AppData\\Roaming\\orca\\codex-runtime-home\\home'
    }
  ])(
    "shows Codex's updater the home its standalone binary is in: $name",
    async ({ platform, env, realPath, home }) => {
      const result = await agentCliUpdaterEnvironment('codex', { env, realPath }, platform)
      expect(result.CODEX_HOME).toBe(home)
      expect(Object.keys(result).filter((key) => /^codex_home$/i.test(key))).toEqual(['CODEX_HOME'])
    }
  )

  it('keeps the home of an install Codex does not place by home', async () => {
    const env = { HOME: '/home/dev', CODEX_HOME: '/home/dev/work-codex' }
    const cli = { env, realPath: NPM_CODEX }
    expect(await agentCliUpdaterEnvironment('codex', cli, 'linux')).toBe(env)
  })

  it('sets no home when the default one is a link to where the binary is', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-codex-updater-home-')))
    try {
      const home = join(root, 'dotfiles-codex')
      await mkdir(home)
      await symlink(home, join(root, '.codex'), 'junction')
      const env = { HOME: root, USERPROFILE: root }
      const realPath = join(home, 'packages', 'standalone', 'releases', '0.177.4', 'bin', 'codex')
      const result = await agentCliUpdaterEnvironment('codex', { env, realPath })
      expect(result).toMatchObject(env)
      expect(result.CODEX_HOME).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
