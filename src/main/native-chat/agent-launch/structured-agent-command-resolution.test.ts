import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const fsStatTargets: string[] = vi.hoisted(() => [])

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof FsPromises>('node:fs/promises')
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      fsStatTargets.push(String(args[0]))
      return actual.stat(...args)
    }
  }
})

import { setAgentFullAccessPolicy } from '../../../shared/agent-launch/permissions/agent-full-access-policy'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  resolveCliCommandAsync,
  withCliCommandLookupPass
} from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { resolveClaudeChildEnvSources } from '../../claude/structured/launch/claude-structured-child-env'
import { resolveCodexStructuredInvocation } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { resolveGuestNativeProgramAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  resolveStructuredAgentCommand,
  resolveStructuredAgentCommandAsync
} from './structured-agent-command-resolution'

const tempDirs: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-structured-cmd-'))
  tempDirs.push(dir)
  return dir
}

function writeExecutable(dir: string, name: string): string {
  const filename = process.platform === 'win32' ? `${name}.cmd` : name
  const filePath = join(dir, filename)
  writeFileSync(filePath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o755)
  }
  return filePath
}

afterEach(() => {
  fsStatTargets.length = 0
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('resolveStructuredAgentCommandAsync', () => {
  it('drops a full access flag from the Command setting while a team blocks it', async () => {
    const binDir = createTempDir()
    writeExecutable(binDir, 'claude')
    const settings = {
      agentCmdOverrides: { claude: 'claude --dangerously-skip-permissions --model opus' }
    }
    const options = { pathEnv: binDir }
    const prefixes = async () => [
      resolveStructuredAgentCommand('claude', settings, options).prefixArgs,
      (await resolveStructuredAgentCommandAsync('claude', settings, options)).prefixArgs
    ]
    const typed = ['--dangerously-skip-permissions', '--model', 'opus']
    expect(await prefixes()).toEqual([typed, typed])
    setAgentFullAccessPolicy(() => true)
    onTestFinished(() => setAgentFullAccessPolicy(() => false))
    expect(await prefixes()).toEqual([
      ['--model', 'opus'],
      ['--model', 'opus']
    ])
  })

  it('matches sync resolution for explicit command overrides and prefix args', async () => {
    const root = createTempDir()
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    const expectedPath = writeExecutable(binDir, 'custom-claude')

    const settings: Pick<GlobalSettings, 'agentCmdOverrides' | 'agentDefaultEnv'> = {
      agentCmdOverrides: { claude: 'custom-claude --model opus' },
      agentDefaultEnv: {}
    }
    const options = { pathEnv: binDir, homePath: root }

    const syncResult = resolveStructuredAgentCommand('claude', settings, options)
    const asyncResult = await resolveStructuredAgentCommandAsync('claude', settings, options)

    expect(asyncResult).toEqual(syncResult)
    expect(asyncResult).toEqual({
      command: expectedPath,
      prefixArgs: ['--model', 'opus'],
      configuredProgram: 'custom-claude'
    })
  })

  it('matches sync stock command resolution for present and missing executables', async () => {
    const root = createTempDir()
    const binDir = join(root, 'bin')
    const emptyDir = join(root, 'empty')
    mkdirSync(binDir, { recursive: true })
    mkdirSync(emptyDir, { recursive: true })
    const expectedPath = writeExecutable(binDir, 'my-agent-bin')

    const settings: Pick<GlobalSettings, 'agentCmdOverrides' | 'agentDefaultEnv'> = {
      agentCmdOverrides: {},
      agentDefaultEnv: {}
    }

    const presentSync = resolveStructuredAgentCommand(
      'claude',
      settings,
      { pathEnv: `${emptyDir}${delimiter}${binDir}`, homePath: root },
      { command: 'my-agent-bin' }
    )
    const presentAsync = await resolveStructuredAgentCommandAsync(
      'claude',
      settings,
      { pathEnv: `${emptyDir}${delimiter}${binDir}`, homePath: root },
      { command: 'my-agent-bin' }
    )
    expect(presentAsync).toEqual(presentSync)
    expect(presentAsync).toEqual({
      command: expectedPath,
      prefixArgs: []
    })

    const missingSync = resolveStructuredAgentCommand(
      'claude',
      settings,
      { pathEnv: emptyDir, homePath: root },
      { command: 'nonexistent-agent-cli-xyz' }
    )
    const missingAsync = await resolveStructuredAgentCommandAsync(
      'claude',
      settings,
      { pathEnv: emptyDir, homePath: root },
      { command: 'nonexistent-agent-cli-xyz' }
    )
    expect(missingAsync).toEqual(missingSync)
    expect(missingAsync.configuredProgram).toBeUndefined()
  })

  it('forwards AbortSignal from Codex and Claude launch resolution into command lookup', async () => {
    const root = createTempDir()
    const codexController = new AbortController()
    let codexSeenSignal: AbortSignal | undefined
    let markCodexEntered: (() => void) | null = null
    const codexEntered = new Promise<void>((resolve) => {
      markCodexEntered = resolve
    })
    const codexPromise = resolveCodexStructuredInvocation({
      signal: codexController.signal,
      resolveEnvironment: async () => ({ PATH: root, HOME: root }),
      resolveWorkingDirectory: () => root,
      resolveCommand: (options) => {
        codexSeenSignal = options?.signal
        markCodexEntered?.()
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true
          })
        })
      }
    })
    await codexEntered
    codexController.abort(new Error('codex probe retired'))
    await expect(codexPromise).rejects.toThrow('codex probe retired')
    expect(codexSeenSignal?.aborted).toBe(true)

    const claudeController = new AbortController()
    let claudeSeenSignal: AbortSignal | undefined
    let markClaudeEntered: (() => void) | null = null
    const claudeEntered = new Promise<void>((resolve) => {
      markClaudeEntered = resolve
    })
    const claudePromise = resolveClaudeChildEnvSources({
      operation: { signal: claudeController.signal },
      resolveInheritedEnv: async () => ({ PATH: root, HOME: root }),
      resolveCommand: (options) => {
        claudeSeenSignal = options?.signal
        markClaudeEntered?.()
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true
          })
        })
      }
    })
    await claudeEntered
    claudeController.abort(new Error('claude probe retired'))
    await expect(claudePromise).rejects.toThrow('claude probe retired')
    expect(claudeSeenSignal?.aborted).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'refuses a newly created WSL Windows shim after a prior absent lookup',
    async () => {
      const root = createTempDir()
      const linuxBin = join(root, 'linux-bin')
      const mntC = join(root, 'mnt-c')
      const winBin = join(mntC, 'tools')
      mkdirSync(linuxBin, { recursive: true })
      mkdirSync(winBin, { recursive: true })
      const pathEnv = `${linuxBin}:${winBin}`

      expect(
        await resolveGuestNativeProgramAsync('opencode-shim-test', { pathEnv, homePath: root }, [
          mntC
        ])
      ).toBe('opencode-shim-test')

      writeExecutable(winBin, 'opencode-shim-test')

      expect(
        await resolveGuestNativeProgramAsync('opencode-shim-test', { pathEnv, homePath: root }, [
          mntC
        ])
      ).toBeNull()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'bounds mounted WSL stats across N and 10N lookups in one refresh pass and resolves launches fresh after a shim appears',
    async () => {
      const root = createTempDir()
      const linuxBin = join(root, 'linux-bin')
      const mntC = join(root, 'mnt-c')
      mkdirSync(linuxBin, { recursive: true })
      const mountDirs = Array.from({ length: 40 }, (_, index) => {
        const dir = join(mntC, `dir-${index}`)
        mkdirSync(dir, { recursive: true })
        return dir
      })
      const pathEnv = [linuxBin, ...mountDirs].join(':')

      const countMountedStatsInPass = async (lookups: number): Promise<number> => {
        fsStatTargets.length = 0
        await withCliCommandLookupPass(async () => {
          const half = Math.floor(lookups / 2)
          const concurrent = await Promise.all(
            Array.from({ length: half }, () =>
              resolveGuestNativeProgramAsync('missing-wsl-agent', { pathEnv, homePath: root }, [
                mntC
              ])
            )
          )
          expect(concurrent.every((result) => result === 'missing-wsl-agent')).toBe(true)
          for (let index = half; index < lookups; index += 1) {
            expect(
              await resolveGuestNativeProgramAsync(
                'missing-wsl-agent',
                { pathEnv, homePath: root },
                [mntC]
              )
            ).toBe('missing-wsl-agent')
          }
        })
        return fsStatTargets.filter((target) => target.startsWith(`${mntC}/`)).length
      }

      // N = 100 and 10N = 1,000 missing lookups in one refresh pass each stat the 40 mount dirs once.
      expect(await countMountedStatsInPass(100)).toBe(40)
      expect(await countMountedStatsInPass(1000)).toBe(40)

      // A Windows shim appearing after the refresh pass must be detected by a fresh launch lookup.
      writeExecutable(mountDirs[0], 'missing-wsl-agent')
      expect(
        await resolveGuestNativeProgramAsync('missing-wsl-agent', { pathEnv, homePath: root }, [
          mntC
        ])
      ).toBeNull()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'prevents a generic resolveCliCommandAsync miss from answering an opt-in WSL lookup',
    async () => {
      const root = createTempDir()
      const linuxBin = join(root, 'linux-bin')
      const mntC = join(root, 'mnt-c')
      const winBin = join(mntC, 'tools')
      mkdirSync(linuxBin, { recursive: true })
      mkdirSync(winBin, { recursive: true })
      const pathEnv = `${linuxBin}:${winBin}`

      await withCliCommandLookupPass(async () => {
        expect(
          await resolveCliCommandAsync('generic-vs-wsl-cli', { pathEnv, homePath: root })
        ).toBe('generic-vs-wsl-cli')

        writeExecutable(winBin, 'generic-vs-wsl-cli')

        // The opt-in WSL lookup uses its own pass key, so the generic miss never hides the new shim.
        expect(
          await resolveGuestNativeProgramAsync('generic-vs-wsl-cli', { pathEnv, homePath: root }, [
            mntC
          ])
        ).toBeNull()
      })
    }
  )
})

it('runs the same file for a custom agent path without its Windows extension, sync or async', async () => {
  const dir = createTempDir()
  writeFileSync(join(dir, 'agent.cmd'), '@echo off\r\n')
  const options = { platform: 'win32' as const, pathEnv: '' }
  const stock = { command: join(dir, 'agent') }
  const expected = { command: join(dir, 'agent.cmd'), prefixArgs: [] }
  expect(resolveStructuredAgentCommand('custom-acp-x', {}, options, stock)).toEqual(expected)
  expect(await resolveStructuredAgentCommandAsync('custom-acp-x', {}, options, stock)).toEqual(
    expected
  )
})
