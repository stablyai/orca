import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  acpHostBackendInput,
  acpHostProgramTakesNewChats,
  findHostProgram,
  resolveAcpLaunchCommand,
  resolveAcpLaunchCommandAsync
} from './acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { acpLaunchSpecFor } from './acp-launch-registry'
import { prepareAcpLaunch } from './acp-structured-launch-preparation'

describe('findHostProgram', () => {
  it('keeps /mnt/<drive> paths on native Linux', async () => {
    const found = await findHostProgram('agy', { PATH: '/mnt/d/tools/bin:/usr/bin' }, [], {
      guestWindowsDriveMounts: [],
      isWslGuest: false,
      resolveCommand: async (_cmd, opts) => {
        const dirs = (opts?.pathEnv ?? '').split(':')
        return dirs.includes('/mnt/d/tools/bin') ? '/mnt/d/tools/bin/agy' : 'agy'
      }
    })
    expect(found).toBe('/mnt/d/tools/bin/agy')
  })

  it('skips Windows drive mounts in WSL and falls through to a Linux binary', async () => {
    const found = await findHostProgram(
      'agy',
      { PATH: '/mnt/c/Users/dev/bin:/usr/local/bin', WSL_DISTRO_NAME: 'Ubuntu' },
      [],
      {
        guestWindowsDriveMounts: ['/mnt/c'],
        isWslGuest: true,
        resolveCommand: async (_cmd, opts) => {
          const dirs = (opts?.pathEnv ?? '').split(':')
          if (dirs.includes('/mnt/c/Users/dev/bin')) {
            return '/mnt/c/Users/dev/bin/agy'
          }
          return dirs.includes('/usr/local/bin') ? '/usr/local/bin/agy' : 'agy'
        }
      }
    )
    expect(found).toBe('/usr/local/bin/agy')
  })

  it('rejects a /mnt/<drive> binary in a WSL guest without mount metadata', async () => {
    const found = await findHostProgram(
      'agy',
      { PATH: '/mnt/c/Users/dev/bin', WSL_DISTRO_NAME: 'Ubuntu' },
      [],
      {
        guestWindowsDriveMounts: [],
        isWslGuest: true,
        resolveCommand: async () => '/mnt/c/Users/dev/bin/agy'
      }
    )
    expect(found).toBeNull()
  })
})

describe('prepareAcpLaunch with a kept relay', () => {
  it('downgrades to kept-only when a kept agent loses its managed runtime or login prep fails', async () => {
    const prepare = vi.fn(async () => {
      throw new Error('login failed')
    })
    const missingRuntime = await prepareAcpLaunch(
      async () => ({
        command: 'agy',
        env: {},
        spec: { command: 'agy', managedRuntime: { label: 'Antigravity' }, account: { prepare } },
        kept: 'running' as const
      }),
      () => {}
    )
    expect(missingRuntime.kept).toBe('only')
    expect(prepare).not.toHaveBeenCalled()

    const failedLogin = await prepareAcpLaunch(
      async () => ({
        command: '/usr/local/bin/agy',
        env: {},
        spec: { command: 'agy', account: { prepare } },
        kept: 'running' as const
      }),
      () => {}
    )
    expect(failedLogin.kept).toBe('only')
    expect(prepare).toHaveBeenCalledTimes(1)

    await expect(
      prepareAcpLaunch(
        async () => ({
          command: '/usr/local/bin/agy',
          env: {},
          spec: { command: 'agy', account: { prepare } }
        }),
        () => {}
      )
    ).rejects.toThrow('login failed')
  })
})

describe('Antigravity Command override resolution', () => {
  const createExecutable = (directory: string, name: string): string => {
    mkdirSync(directory, { recursive: true })
    const file = join(directory, process.platform === 'win32' ? `${name}.cmd` : name)
    writeFileSync(file, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\necho ok\n')
    if (process.platform !== 'win32') {
      chmodSync(file, 0o755)
    }
    return file
  }

  it('honors agentCmdOverrides for Antigravity chat launch and host backend outside PATH', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-agy-override-'))
    try {
      const home = join(dir, 'home')
      const stateDir = join(dir, 'state')
      const customAgy = createExecutable(join(home, 'custom-bin'), 'agy')
      const pathBin = join(dir, 'path-bin')
      createExecutable(pathBin, 'agy')

      const override = process.platform === 'win32' ? customAgy : '~/custom-bin/agy'
      const envNoPath = { HOME: home, USERPROFILE: home, PATH: join(dir, 'empty-bin') }
      const settings = { agentCmdOverrides: { antigravity: override } }

      const syncResolved = resolveAcpLaunchCommand(ANTIGRAVITY_LAUNCH_SPEC, envNoPath, {
        commandSettings: settings,
        dataDirectory: null
      })
      const asyncResolved = await resolveAcpLaunchCommandAsync(ANTIGRAVITY_LAUNCH_SPEC, envNoPath, {
        commandSettings: settings,
        dataDirectory: null
      })
      expect(syncResolved.command).toBe(customAgy)
      expect(asyncResolved.command).toBe(customAgy)

      const backend = await acpHostBackendInput(
        ANTIGRAVITY_LAUNCH_SPEC,
        envNoPath,
        stateDir,
        settings
      )
      expect(backend?.command).toBe(customAgy)
      expect(
        await acpHostProgramTakesNewChats(ANTIGRAVITY_LAUNCH_SPEC, envNoPath, stateDir, settings)
      ).toBe(true)

      // An unrunnable explicit override must not silently fall back to PATH.
      const invalidSettings = { agentCmdOverrides: { antigravity: join(dir, 'missing', 'agy') } }
      const envWithPath = { HOME: home, USERPROFILE: home, PATH: pathBin }
      const invalidBackend = await acpHostBackendInput(
        ANTIGRAVITY_LAUNCH_SPEC,
        envWithPath,
        stateDir,
        invalidSettings
      )
      expect(invalidBackend?.command).toBe('agy')
      expect(invalidBackend?.commandResolutionError?.message).toContain('Command setting')
      expect(
        await acpHostProgramTakesNewChats(
          ANTIGRAVITY_LAUNCH_SPEC,
          envWithPath,
          stateDir,
          invalidSettings
        )
      ).toBe(false)

      // Wrapper overrides preserve prefixArgs in host backend probes/sign-in.
      const wrapperBin = createExecutable(join(dir, 'wrappers'), 'wrap')
      const wrapperSettings = {
        agentCmdOverrides: { antigravity: `"${wrapperBin}" --flag "${override}"` }
      }
      const wrapperBackend = await acpHostBackendInput(
        ANTIGRAVITY_LAUNCH_SPEC,
        envNoPath,
        stateDir,
        wrapperSettings
      )
      expect(wrapperBackend?.command).toBe(wrapperBin)
      expect(wrapperBackend?.prefixArgs).toEqual(['--flag', customAgy])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('finds default ~/.gemini/bin/agy without an explicit override', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-agy-gemini-bin-'))
    try {
      const home = join(dir, 'home')
      const stateDir = join(dir, 'state')
      const geminiAgy = createExecutable(join(home, '.gemini', 'bin'), 'agy')
      const envNoPath = { HOME: home, USERPROFILE: home, PATH: join(dir, 'empty-bin') }

      const backend = await acpHostBackendInput(ANTIGRAVITY_LAUNCH_SPEC, envNoPath, stateDir, {})
      expect(backend?.command).toBe(geminiAgy)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('OpenCode Command override resolution', () => {
  // OpenCode 2's `acp` refuses `--standalone`, which its terminal Command carries.
  it.each(['opencode', 'opencode2'])('drops --standalone before %s acp', async (agent) => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-opencode-override-'))
    try {
      const program = join(dir, process.platform === 'win32' ? `${agent}.cmd` : agent)
      writeFileSync(program, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
      chmodSync(program, 0o755)
      const spec = acpLaunchSpecFor(agent)
      if (!spec) {
        throw new Error(`no ACP launch spec for ${agent}`)
      }
      const env = { HOME: dir, USERPROFILE: dir, PATH: join(dir, 'empty-bin') }
      const settings = { agentCmdOverrides: { [agent]: `"${program}" --print-logs --standalone` } }
      const options = { commandSettings: settings, dataDirectory: null }
      const args = spec.args({ fullAccess: false, pluginDirs: [] })

      for (const resolved of [
        resolveAcpLaunchCommand(spec, env, options),
        await resolveAcpLaunchCommandAsync(spec, env, options)
      ]) {
        expect(resolved.command).toBe(program)
        expect([...resolved.prefixArgs, ...args]).toEqual(['--print-logs', 'acp'])
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('ZCode Command override resolution', () => {
  it('preserves wrapper script args while stripping terminal flags before app-server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-zcode-override-'))
    try {
      const program = join(dir, process.platform === 'win32' ? 'node.cmd' : 'node')
      writeFileSync(program, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
      chmodSync(program, 0o755)
      const spec = acpLaunchSpecFor('zcode')
      if (!spec) {
        throw new Error('no ACP launch spec for zcode')
      }
      const env = { HOME: dir, USERPROFILE: dir, PATH: join(dir, 'empty-bin') }
      const settings = {
        agentCmdOverrides: {
          zcode: `"${program}" zcode.cjs --mode yolo --continue --resume s1`
        }
      }
      const options = { commandSettings: settings, dataDirectory: null }
      const args = spec.args({ fullAccess: false, pluginDirs: [] })

      for (const resolved of [
        resolveAcpLaunchCommand(spec, env, options),
        await resolveAcpLaunchCommandAsync(spec, env, options)
      ]) {
        expect(resolved.command).toBe(program)
        expect([...resolved.prefixArgs, ...args]).toEqual(['zcode.cjs', 'app-server', '--stdio'])
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['--disallowed-tools Bash', '--disallowedTools=Bash'])(
    'fails closed when Command override carries %s',
    async (flagArg) => {
      const dir = mkdtempSync(join(tmpdir(), 'acp-zcode-disallowed-'))
      try {
        const program = join(dir, process.platform === 'win32' ? 'zcode.cmd' : 'zcode')
        writeFileSync(program, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
        chmodSync(program, 0o755)
        const spec = acpLaunchSpecFor('zcode')
        if (!spec) {
          throw new Error('no ACP launch spec for zcode')
        }
        const env = { HOME: dir, USERPROFILE: dir, PATH: join(dir, 'empty-bin') }
        const options = {
          commandSettings: { agentCmdOverrides: { zcode: `"${program}" ${flagArg}` } },
          dataDirectory: null
        }

        expect(() => resolveAcpLaunchCommand(spec, env, options)).toThrow(
          expect.objectContaining({
            name: 'AgentSessionPreSpawnError',
            reason: 'agentCommandNotRunnable'
          })
        )
        await expect(resolveAcpLaunchCommandAsync(spec, env, options)).rejects.toThrow(
          expect.objectContaining({
            name: 'AgentSessionPreSpawnError',
            reason: 'agentCommandNotRunnable'
          })
        )
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
