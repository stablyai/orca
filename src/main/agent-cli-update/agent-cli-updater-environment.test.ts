import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import { quotePosixShellUnlessPlain } from '../../shared/shell/launch/shell-argument-quoting'
import {
  agentCliUpdateCommand,
  agentCliUpdaterEnvironment,
  agentCliUpdaterLaunch
} from './agent-cli-updater-environment'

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

describe('the command shown for an npm or bun install', () => {
  const npmInstall = { runnable: false, command: 'npm install -g omp@latest' } as const
  const shown = (over: object, plan: Parameters<typeof agentCliUpdateCommand>[1]) =>
    agentCliUpdateCommand(
      {
        command: 'omp',
        packageManager: {
          kind: 'npm',
          link: '/opt/bin/omp',
          commandOnPath: true,
          managerOnPath: true,
          ...over
        }
      },
      plan
    )

  it('is the plain one where PATH leads to the owning npm', () => {
    expect(shown({}, npmInstall)).toBe('npm install -g omp@latest')
    expect(shown({ commandOnPath: false }, npmInstall)).toBe('npm install -g omp@latest')
  })

  it("leads with the owning folder for an updater behind the user's own link", () => {
    expect(shown({ commandOnPath: false }, { runnable: true, args: ['update'] })).toBe(
      'PATH=/opt/bin:"$PATH" omp update'
    )
  })

  it("is bun's for a bun install", () => {
    expect(shown({ kind: 'bun' }, npmInstall)).toBe('bun add -g omp@latest')
  })

  it('leads with the owning folder, quoted, where PATH leads elsewhere', () => {
    const elsewhere = { link: '/opt/a "$b"!/bin/omp; x', managerOnPath: false }
    const folder = `PATH='/opt/a "$b"!/bin':"$PATH"`
    expect(shown(elsewhere, npmInstall)).toBe(`${folder} npm install -g omp@latest`)
    expect(shown(elsewhere, { runnable: true, args: ['update'] })).toBe(`${folder} 'omp; x' update`)
    expect(shown(elsewhere, { runnable: false, command: 'https://example.com' })).toBe(
      'https://example.com'
    )
  })

  it('formats runnable npm and bun runner plans with PATH only when managerOnPath is false', () => {
    const npmPlan = {
      runnable: true,
      runner: 'npm',
      args: ['install', '-g', '@deepseek-ai/dsh@latest']
    } satisfies Parameters<typeof agentCliUpdateCommand>[1]
    const bunPlan = {
      runnable: true,
      runner: 'bun',
      args: ['add', '-g', '@deepseek-ai/dsh@latest']
    } satisfies Parameters<typeof agentCliUpdateCommand>[1]

    expect(shown({ managerOnPath: true, commandOnPath: true }, npmPlan)).toBe(
      'npm install -g @deepseek-ai/dsh@latest'
    )
    expect(shown({ managerOnPath: true, commandOnPath: false }, npmPlan)).toBe(
      'npm install -g @deepseek-ai/dsh@latest'
    )
    expect(shown({ managerOnPath: false }, npmPlan)).toBe(
      'PATH=/opt/bin:"$PATH" npm install -g @deepseek-ai/dsh@latest'
    )
    expect(shown({ kind: 'bun', managerOnPath: true }, bunPlan)).toBe(
      'bun add -g @deepseek-ai/dsh@latest'
    )
    expect(shown({ kind: 'bun', managerOnPath: false }, bunPlan)).toBe(
      'PATH=/opt/bin:"$PATH" bun add -g @deepseek-ai/dsh@latest'
    )
    expect(agentCliUpdateCommand({ command: 'dsh' }, npmPlan)).toBe(
      'npm install -g @deepseek-ai/dsh@latest'
    )
  })

  it('quotes --prefix paths with spaces or shell metacharacters and pins all Bun install dirs for bun roots', () => {
    const spacedNpmPlan = {
      runnable: true,
      runner: 'npm',
      prefix: '/opt/my tools',
      args: ['install', '-g', '--prefix', '/opt/my tools', '@deepseek-ai/dsh@latest']
    } satisfies Parameters<typeof agentCliUpdateCommand>[1]
    const defaultBunRoot = join(homedir(), '.bun')
    const defaultBunPlan = {
      runnable: true,
      runner: 'bun',
      prefix: defaultBunRoot,
      args: ['add', '-g', '@deepseek-ai/dsh@latest']
    } satisfies Parameters<typeof agentCliUpdateCommand>[1]
    const customBunPlan = {
      runnable: true,
      runner: 'bun',
      prefix: '/custom/my bun',
      args: ['add', '-g', '@deepseek-ai/dsh@latest']
    } satisfies Parameters<typeof agentCliUpdateCommand>[1]

    const savedPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    try {
      const defaultBunEnv = [
        `BUN_INSTALL=${quotePosixShellUnlessPlain(defaultBunRoot)}`,
        `BUN_INSTALL_GLOBAL_DIR=${quotePosixShellUnlessPlain(posix.join(defaultBunRoot, 'install', 'global'))}`,
        `BUN_INSTALL_BIN=${quotePosixShellUnlessPlain(posix.join(defaultBunRoot, 'bin'))}`
      ].join(' ')
      const customBunEnv =
        "BUN_INSTALL='/custom/my bun' BUN_INSTALL_GLOBAL_DIR='/custom/my bun/install/global' BUN_INSTALL_BIN='/custom/my bun/bin'"

      expect(shown({ managerOnPath: true }, spacedNpmPlan)).toBe(
        "npm install -g --prefix '/opt/my tools' @deepseek-ai/dsh@latest"
      )
      expect(shown({ kind: 'bun', managerOnPath: true }, defaultBunPlan)).toBe(
        `${defaultBunEnv} bun add -g @deepseek-ai/dsh@latest`
      )
      expect(shown({ kind: 'bun', managerOnPath: true }, customBunPlan)).toBe(
        `${customBunEnv} bun add -g @deepseek-ai/dsh@latest`
      )
      expect(shown({ kind: 'bun', managerOnPath: false }, customBunPlan)).toBe(
        `PATH=/opt/bin:"$PATH" ${customBunEnv} bun add -g @deepseek-ai/dsh@latest`
      )
      expect(
        shown(
          { kind: 'bun', link: '/alias/bin/dsh', folder: '/actual/bin', managerOnPath: false },
          customBunPlan
        )
      ).toBe(`PATH=/actual/bin:"$PATH" ${customBunEnv} bun add -g @deepseek-ai/dsh@latest`)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: savedPlatform })
    }

    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const winPlan = (prefix: string) =>
        ({
          runnable: true,
          runner: 'npm',
          prefix,
          args: ['install', '-g', '--prefix', prefix, '@deepseek-ai/dsh@latest']
        }) satisfies Parameters<typeof agentCliUpdateCommand>[1]
      expect(
        agentCliUpdateCommand(
          { command: 'dsh' },
          winPlan('C:\\Users\\Alice\\AppData\\Roaming\\npm')
        )
      ).toBe(
        'npm install -g --prefix C:\\Users\\Alice\\AppData\\Roaming\\npm @deepseek-ai/dsh@latest'
      )
      expect(
        agentCliUpdateCommand(
          { command: 'dsh' },
          winPlan('C:\\Users\\Alice Smith\\AppData\\Roaming\\npm')
        )
      ).toBe(
        'npm install -g --prefix "C:\\Users\\Alice Smith\\AppData\\Roaming\\npm" @deepseek-ai/dsh@latest'
      )
      expect(
        agentCliUpdateCommand({ command: 'dsh' }, winPlan('C:\\Users\\A&B\\AppData\\Roaming\\npm'))
      ).toBe(
        'npm install -g --prefix "C:\\Users\\A&B\\AppData\\Roaming\\npm" @deepseek-ai/dsh@latest'
      )
      expect(
        agentCliUpdateCommand({ command: 'dsh' }, winPlan('C:\\Program Files (x86)\\npm'))
      ).toBe('npm install -g --prefix "C:\\Program Files (x86)\\npm" @deepseek-ai/dsh@latest')
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: savedPlatform })
    }
  })
})

describe('agentCliUpdaterLaunch with a package-manager runner', () => {
  const runnerFile = (name: 'npm' | 'bun') => (process.platform === 'win32' ? `${name}.cmd` : name)

  it('resolves npm and bun from PATH or prepended manager bin and throws when missing', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-runner-launch-')))
    try {
      const owningBin = join(root, 'owning', 'bin')
      const otherBin = join(root, 'other', 'bin')
      const emptyBin = join(root, 'empty', 'bin')
      await mkdir(owningBin, { recursive: true })
      await mkdir(otherBin, { recursive: true })
      await mkdir(emptyBin, { recursive: true })

      const owningNpm = join(owningBin, runnerFile('npm'))
      const owningBun = join(owningBin, runnerFile('bun'))
      const otherNpm = join(otherBin, runnerFile('npm'))
      await writeFile(owningNpm, '', { mode: 0o755 })
      await writeFile(owningBun, '', { mode: 0o755 })
      await writeFile(otherNpm, '', { mode: 0o755 })

      const npmPlan = {
        runnable: true,
        runner: 'npm',
        args: ['install', '-g', '@deepseek-ai/dsh@latest']
      } satisfies NonNullable<Parameters<typeof agentCliUpdaterLaunch>[2]>
      const bunPlan = {
        runnable: true,
        runner: 'bun',
        prefix: join(root, 'owning'),
        args: ['add', '-g', '@deepseek-ai/dsh@latest']
      } satisfies NonNullable<Parameters<typeof agentCliUpdaterLaunch>[2]>

      const onPath = await agentCliUpdaterLaunch(
        'dsh',
        {
          command: 'dsh',
          program: join(otherBin, 'dsh'),
          realPath: join(root, 'other', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'bin', 'dsh'),
          env: { PATH: otherBin },
          packageManager: {
            kind: 'npm',
            link: join(otherBin, 'dsh'),
            commandOnPath: true,
            managerOnPath: true
          }
        },
        npmPlan
      )
      expect(onPath).toEqual({ program: otherNpm, env: { PATH: otherBin } })

      const offPathNpm = await agentCliUpdaterLaunch(
        'dsh',
        {
          command: 'dsh',
          program: join(otherBin, 'dsh'),
          realPath: join(
            root,
            'owning',
            'lib',
            'node_modules',
            '@deepseek-ai',
            'dsh',
            'bin',
            'dsh'
          ),
          env: { PATH: otherBin },
          packageManager: {
            kind: 'npm',
            link: join(owningBin, 'dsh'),
            commandOnPath: false,
            managerOnPath: false
          }
        },
        npmPlan
      )
      expect(offPathNpm).toEqual({
        program: owningNpm,
        env: { PATH: [owningBin, otherBin].join(delimiter) }
      })

      const offPathBun = await agentCliUpdaterLaunch(
        'dsh',
        {
          command: 'dsh',
          program: join(otherBin, 'dsh'),
          realPath: join(
            root,
            'owning',
            'install',
            'global',
            'node_modules',
            '@deepseek-ai',
            'dsh',
            'bin',
            'dsh'
          ),
          env: {
            PATH: otherBin,
            BUN_INSTALL: join(root, 'conflicting-bun'),
            BUN_INSTALL_GLOBAL_DIR: join(root, 'conflicting-bun', 'global'),
            BUN_INSTALL_BIN: join(root, 'conflicting-bun', 'custom-bin')
          },
          packageManager: {
            kind: 'bun',
            link: join(owningBin, 'dsh'),
            commandOnPath: false,
            managerOnPath: false
          }
        },
        bunPlan
      )
      expect(offPathBun).toEqual({
        program: owningBun,
        env: {
          PATH: [owningBin, otherBin].join(delimiter),
          BUN_INSTALL: join(root, 'owning'),
          BUN_INSTALL_GLOBAL_DIR: join(root, 'owning', 'install', 'global'),
          BUN_INSTALL_BIN: join(root, 'owning', 'bin')
        }
      })

      await expect(
        agentCliUpdaterLaunch(
          'dsh',
          {
            command: 'dsh',
            program: join(emptyBin, 'dsh'),
            realPath: join(root, 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'bin', 'dsh'),
            env: { PATH: emptyBin },
            packageManager: {
              kind: 'npm',
              link: join(emptyBin, 'dsh'),
              commandOnPath: true,
              managerOnPath: true
            }
          },
          npmPlan
        )
      ).rejects.toThrow('Could not find npm on PATH to update dsh.')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('overrides pre-existing BUN_INSTALL, BUN_INSTALL_GLOBAL_DIR, and BUN_INSTALL_BIN with the planned prefix', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-runner-bun-env-')))
    try {
      const plannedRoot = join(root, 'planned-bun')
      const plannedBin = join(plannedRoot, 'bin')
      await mkdir(plannedBin, { recursive: true })
      const bunBinary = join(plannedBin, runnerFile('bun'))
      await writeFile(bunBinary, '', { mode: 0o755 })

      const launched = await agentCliUpdaterLaunch(
        'dsh',
        {
          command: 'dsh',
          program: join(plannedBin, 'dsh'),
          realPath: join(
            plannedRoot,
            'install',
            'global',
            'node_modules',
            '@deepseek-ai',
            'dsh',
            'bin',
            'dsh'
          ),
          env: {
            PATH: plannedBin,
            BUN_INSTALL: join(root, 'other-bun'),
            BUN_INSTALL_GLOBAL_DIR: join(root, 'redirected-global'),
            BUN_INSTALL_BIN: join(root, 'redirected-bin')
          },
          packageManager: {
            kind: 'bun',
            link: join(plannedBin, 'dsh'),
            folder: plannedBin,
            commandOnPath: true,
            managerOnPath: true
          }
        },
        {
          runnable: true,
          runner: 'bun',
          prefix: plannedRoot,
          args: ['add', '-g', '@deepseek-ai/dsh@latest']
        }
      )
      expect(launched).toEqual({
        program: bunBinary,
        env: {
          PATH: plannedBin,
          BUN_INSTALL: plannedRoot,
          BUN_INSTALL_GLOBAL_DIR: join(plannedRoot, 'install', 'global'),
          BUN_INSTALL_BIN: plannedBin
        }
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
