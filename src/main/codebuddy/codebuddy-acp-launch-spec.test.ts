import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentCliUpdateDefinition } from '../agent-cli-update/agent-cli-update-agents'
import { resolveAcpLaunchSpecForCommand } from '../acp/launch/acp-launch-command'
import { resolveAcpLaunchInvocation } from '../acp/launch/acp-structured-launch-resolution'
import { acpMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { CODEBUDDY_LAUNCH_SPEC } from './codebuddy-acp-launch-spec'
import { resolveWorkBuddyLaunchCommand } from './workbuddy-bundled-cli'

const WORKBUDDY_ARGS = ['--serve', '--acp', '--acp-transport', 'stdio']
const SCRIPT = 'resources/app.asar.unpacked/cli/bin/codebuddy'
const ELECTRON_ENV = {
  CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1',
  ELECTRON_RUN_AS_NODE: '1',
  CODEBUDDY_NODE_RUN_AS_NODE: '1'
}
const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

describe('CodeBuddy chat launch', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-workbuddy-'))
  })

  afterEach(() => {
    setPlatform(originalPlatform)
    rmSync(home, { recursive: true, force: true })
  })

  function bundledBin(appName: string): string {
    return join(home, 'Applications', appName, 'Contents/Resources/app.asar.unpacked/cli/bin')
  }

  function install(folder: string): string {
    return write(join(folder, 'codebuddy'))
  }

  function write(path: string, content = '#!/bin/sh\n'): string {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    chmodSync(path, 0o755)
    return path
  }

  function shellEnv(path: string) {
    return {
      PATH: path,
      HOME: home,
      LOCALAPPDATA: join(home, 'Local'),
      ProgramFiles: join(home, 'PF')
    }
  }

  function structuredLaunch(path: string) {
    return resolveAcpLaunchInvocation(
      CODEBUDDY_LAUNCH_SPEC,
      { variable: 'CODEBUDDY_CONFIG_DIR', path: join(home, '.codebuddy') },
      {
        resolveEnvironment: async () => shellEnv(path),
        inheritedEnv: {},
        dataDirectory: join(home, 'data')
      }
    )
  }

  function checkedLaunch(path: string) {
    return acpMetadata(CODEBUDDY_LAUNCH_SPEC).launchCheck!.resolveLaunch(shellEnv(path), {})
  }

  const chatArgs = (spec: typeof CODEBUDDY_LAUNCH_SPEC) =>
    spec.args({ fullAccess: false, pluginDirs: [] })

  // These run real lookups over shell scripts and symlinks.
  describe.skipIf(originalPlatform === 'win32')('with POSIX programs', () => {
    it.each(['WorkBuddy.app', 'WorkBuddy AI.app'])(
      'runs the CLI bundled in %s as its lite ACP server with HTTP auth left on',
      async (appName) => {
        const program = install(bundledBin(appName))

        const launch = await structuredLaunch(bundledBin(appName))
        const check = await checkedLaunch(bundledBin(appName))

        for (const resolved of [launch, check]) {
          expect(resolved.command).toBe(program)
          expect(resolved.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE).toBe('1')
          expect(resolved.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
          expect(resolved.env).not.toHaveProperty('CODEBUDDY_NODE_RUN_AS_NODE')
        }
        expect(chatArgs(launch.spec)).toEqual(WORKBUDDY_ARGS)
      }
    )

    it('launches a symlink to the bundled CLI as the bundle, keeping the symlink as the command', async () => {
      const program = install(bundledBin('WorkBuddy.app'))
      const link = join(home, '.local/bin/codebuddy')
      mkdirSync(join(home, '.local/bin'), { recursive: true })
      symlinkSync(program, link)

      const launch = await structuredLaunch('')
      const check = await checkedLaunch('')

      for (const resolved of [launch, check]) {
        expect(resolved.command).toBe(link)
        expect(resolved.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE).toBe('1')
        expect(resolved.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
        expect(resolved.env).not.toHaveProperty('CODEBUDDY_NODE_RUN_AS_NODE')
      }
      expect(chatArgs(launch.spec)).toEqual(WORKBUDDY_ARGS)
    })

    it.each(['WorkBuddy.app', 'WorkBuddy AI.app'])(
      'runs the installed %s on its own Electron when PATH has no node',
      async (appName) => {
        setPlatform('darwin')
        const contents = join(home, 'Applications', appName, 'Contents')
        const expected = {
          command: write(join(contents, 'MacOS/Electron')),
          prefixArgs: [install(bundledBin(appName))]
        }

        const launch = await structuredLaunch('')
        const check = await checkedLaunch('')
        const chat = await acpMetadata(CODEBUDDY_LAUNCH_SPEC).chatProgram!.resolve(shellEnv(''), {})

        for (const resolved of [launch, check, chat]) {
          expect(resolved).toMatchObject(expected)
          expect(resolved.env).toMatchObject(ELECTRON_ENV)
        }
        expect(chatArgs(launch.spec)).toEqual(WORKBUDDY_ARGS)
      }
    )

    it.each([
      ['a version manager install off PATH', (): string => '', '.volta/bin'],
      [
        'an install on a relative PATH entry',
        (): string => relative(process.cwd(), join(home, 'b')),
        'b'
      ]
    ])('prefers %s over the bundled CLI', async (_name, path, folder) => {
      setPlatform('darwin')
      install(join(home, folder))
      install(bundledBin('WorkBuddy.app'))
      write(join(home, 'Applications/WorkBuddy.app/Contents/MacOS/Electron'))

      const launch = await structuredLaunch(path())
      const check = await checkedLaunch(path())

      for (const resolved of [launch, check]) {
        expect(resolved.command.endsWith(join(folder, 'codebuddy'))).toBe(true)
        expect(resolved.env).not.toHaveProperty('CODEBUDDY_FORCE_LITE_WB_BUNDLE')
      }
      expect(chatArgs(launch.spec)).toEqual(['--acp'])
    })
  })

  it.each([
    ['WorkBuddy', 'workbuddy'],
    ['WorkBuddy AI', 'workbuddy-ai']
  ])('runs an installed %s on Linux on its own Electron', async (appName, binary) => {
    setPlatform('linux')
    const roots = [join(home, 'opt/WorkBuddy'), join(home, 'opt/WorkBuddy AI')]
    const root = join(home, 'opt', appName)
    const expected = {
      command: write(join(root, binary)),
      prefixArgs: [write(join(root, SCRIPT))]
    }

    expect(
      await resolveWorkBuddyLaunchCommand({ env: {}, homePath: home, linuxRoots: roots })
    ).toEqual(expected)

    const spec = await resolveAcpLaunchSpecForCommand(
      CODEBUDDY_LAUNCH_SPEC,
      `/opt/${appName}/${binary}`,
      [`/opt/${appName}/${SCRIPT}`]
    )
    expect(spec.env).toMatchObject(ELECTRON_ENV)
  })

  describe('on Windows', () => {
    beforeEach(() => setPlatform('win32'))

    function installVersion(root: string, version: string, exe = 'WorkBuddy-app.exe') {
      const folder = join(root, 'versions', version)
      return {
        command: write(join(folder, exe), ''),
        prefixArgs: [write(join(folder, SCRIPT), '')]
      }
    }

    function activate(root: string, version: string): void {
      write(join(root, 'activation.record'), `WB-ACTIVATION-1\r\n3\r\nhealthy\r\n${version}\r\n`)
    }

    it.each([
      ['WorkBuddy', '5.13.2', 'WorkBuddy-app.exe'],
      ['WorkBuddy AI', '5.13.4', 'WorkBuddyAI-app.exe']
    ])('runs the activated %s %s script on its own Electron', async (appName, version, exe) => {
      const root = join(home, 'Local', 'Programs', appName)
      const expected = installVersion(root, version, exe)
      installVersion(root, '5.11.0', exe)
      installVersion(root, '5.14.0', exe)
      write(join(root, 'WorkBuddy.exe'), '')
      activate(root, version)

      const launch = await structuredLaunch('')
      const check = await checkedLaunch('')
      const chat = await acpMetadata(CODEBUDDY_LAUNCH_SPEC).chatProgram!.resolve(shellEnv(''), {})

      for (const resolved of [launch, check, chat]) {
        expect(resolved).toMatchObject(expected)
        expect(resolved.env).toMatchObject(ELECTRON_ENV)
      }
      expect(chatArgs(launch.spec)).toEqual(WORKBUDDY_ARGS)
    })

    it.each([undefined, '../escape'])(
      'runs the newest version folder when the activation record names %s',
      async (recorded) => {
        const root = join(home, 'Local', 'WorkBuddy')
        installVersion(root, '5.9.0')
        const newest = installVersion(root, '5.11.0')
        installVersion(root, '99.0')
        write(join(root, 'escape', 'WorkBuddy-app.exe'), '')
        write(join(root, 'escape', SCRIPT), '')
        if (recorded) {
          activate(root, recorded)
        }

        const launch = await structuredLaunch('')

        expect(launch).toMatchObject(newest)
        expect(launch.env).toMatchObject(ELECTRON_ENV)
      }
    )

    it('never runs the root bootstrapper when no version folder is usable', async () => {
      const root = join(home, 'Local', 'WorkBuddy')
      write(join(root, 'versions', '5.13.2', SCRIPT), '')
      write(join(root, 'WorkBuddy.exe'), '')
      write(join(root, SCRIPT), '')

      expect(await resolveWorkBuddyLaunchCommand({ env: shellEnv(''), homePath: home })).toBeNull()
    })

    it('runs an unversioned install on the app executable beside it', async () => {
      const root = join(home, 'PF', 'WorkBuddy')
      const command = write(join(root, 'WorkBuddy.exe'), '')
      const script = write(join(root, SCRIPT), '')

      const launch = await structuredLaunch('')

      expect(launch).toMatchObject({ command, prefixArgs: [script] })
      expect(launch.env).toMatchObject(ELECTRON_ENV)
    })
  })

  it.each([
    ['a custom install folder on its Electron', 'CustomWB/versions/5.13.2/WorkBuddy-app.exe', '1'],
    ['a WorkBuddy install on node', 'node', undefined]
  ])('specializes the bundled script of %s', async (_name, program, runAsNode) => {
    const folder = runAsNode ? 'CustomWB/versions/5.13.2' : 'WorkBuddy'

    const spec = await resolveAcpLaunchSpecForCommand(CODEBUDDY_LAUNCH_SPEC, join(home, program), [
      join(home, folder, SCRIPT)
    ])

    expect(spec.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE).toBe('1')
    expect(spec.env.ELECTRON_RUN_AS_NODE).toBe(runAsNode)
    expect(spec.env.CODEBUDDY_NODE_RUN_AS_NODE).toBe(runAsNode)
  })

  const CN = 'https://www.workbuddy.cn/'
  const GLOBAL = 'https://www.workbuddy.ai/'
  const WINDOWS_ROOT = 'C:\\Users\\me\\AppData\\Local\\Programs'

  it.each([
    ['/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy', CN],
    [`${WINDOWS_ROOT}\\WorkBuddy\\versions\\5.13.2\\${SCRIPT.replaceAll('/', '\\')}`, CN],
    [`/opt/WorkBuddy AI/${SCRIPT}`, GLOBAL]
  ])('leaves updating %s to the desktop app', (program, url) => {
    const updates = agentCliUpdateDefinition('codebuddy')

    expect(updates.latest('2.185.0', program)).toMatchObject({ kind: 'bundled' })
    expect(updates.plan('2.185.0', program)).toEqual({ runnable: false, command: url })
  })
})
