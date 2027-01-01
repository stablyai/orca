import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentCliUpdateDefinition } from '../agent-cli-update/agent-cli-update-agents'
import { resolveAcpLaunchInvocation } from '../acp/launch/acp-structured-launch-resolution'
import type { AcpLaunchInvocationDeps } from '../acp/launch/acp-launch-invocation'
import { acpMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { CODEBUDDY_LAUNCH_SPEC } from './codebuddy-acp-launch-spec'

const WORKBUDDY_ARGS = ['--serve', '--acp', '--acp-transport', 'stdio']
const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

// WorkBuddy is a macOS app; Windows lookup would not match these extensionless programs.
describe.skipIf(originalPlatform === 'win32')('CodeBuddy chat launch', () => {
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
    mkdirSync(folder, { recursive: true })
    const program = join(folder, 'codebuddy')
    writeFileSync(program, '#!/bin/sh\n')
    chmodSync(program, 0o755)
    return program
  }

  function structuredLaunch(
    path: string,
    resolveCommand?: AcpLaunchInvocationDeps['resolveCommand']
  ) {
    return resolveAcpLaunchInvocation(
      CODEBUDDY_LAUNCH_SPEC,
      { variable: 'CODEBUDDY_CONFIG_DIR', path: join(home, '.codebuddy') },
      {
        resolveEnvironment: async () => ({ PATH: path, HOME: home }),
        inheritedEnv: {},
        dataDirectory: join(home, 'data'),
        ...(resolveCommand ? { resolveCommand } : {})
      }
    )
  }

  function checkedLaunch(path: string) {
    return acpMetadata(CODEBUDDY_LAUNCH_SPEC).launchCheck!.resolveLaunch(
      { PATH: path, HOME: home },
      {}
    )
  }

  it.each(['WorkBuddy.app', 'WorkBuddy AI.app'])(
    'runs the CLI bundled in %s as its lite ACP server with HTTP auth left on',
    async (appName) => {
      const program = install(bundledBin(appName))

      const launch = await structuredLaunch(bundledBin(appName))
      const check = await checkedLaunch(bundledBin(appName))

      for (const resolved of [launch, check]) {
        expect(resolved.command).toBe(program)
        expect(resolved.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE).toBe('1')
      }
      expect(launch.spec.args({ fullAccess: false, pluginDirs: [] })).toEqual(WORKBUDDY_ARGS)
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
    }
    expect(launch.spec.args({ fullAccess: false, pluginDirs: [] })).toEqual(WORKBUDDY_ARGS)
  })

  it('finds an installed WorkBuddy when no codebuddy is installed', async () => {
    setPlatform('darwin')
    const program = install(bundledBin('WorkBuddy AI.app'))

    const launch = await structuredLaunch('', (command, options) =>
      options?.pathEnv?.split(delimiter).includes(bundledBin('WorkBuddy AI.app'))
        ? program
        : command
    )

    expect(launch.command).toBe(program)
    expect(launch.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE).toBe('1')
  })

  it('prefers a version manager install off PATH over the bundled CLI', async () => {
    setPlatform('darwin')
    const program = install(join(home, '.volta/bin'))
    install(bundledBin('WorkBuddy.app'))

    const launch = await structuredLaunch('')
    const check = await checkedLaunch('')

    for (const resolved of [launch, check]) {
      expect(resolved.command).toBe(program)
      expect(resolved.env).not.toHaveProperty('CODEBUDDY_FORCE_LITE_WB_BUNDLE')
    }
    expect(launch.spec.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])
  })

  it.each([
    ['WorkBuddy.app', 'https://www.workbuddy.cn/'],
    ['WorkBuddy AI.app', 'https://www.workbuddy.ai/']
  ])('leaves updating the CLI bundled in %s to the desktop app', (appName, url) => {
    const program = join(bundledBin(appName), 'codebuddy')
    const updates = agentCliUpdateDefinition('codebuddy')

    expect(updates.latest('2.185.0', program)).toMatchObject({ kind: 'bundled' })
    expect(updates.plan('2.185.0', program)).toEqual({ runnable: false, command: url })
  })

  it('updates a standalone CLI with its own command', () => {
    const program = join(home, '.local/bin/codebuddy')
    const updates = agentCliUpdateDefinition('codebuddy')

    expect(updates.latest('2.185.0', program)).toEqual({
      kind: 'npm',
      package: '@tencent-ai/codebuddy-code'
    })
    expect(updates.plan('2.185.0', program)).toEqual({ runnable: true, args: ['update'] })
  })
})
