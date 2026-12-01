import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { resetMissingCliCacheForTest } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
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
  resetMissingCliCacheForTest()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('resolveStructuredAgentCommandAsync', () => {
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
    'refuses a newly created WSL Windows shim on default resolveGuestNativeProgramAsync even after a cached miss',
    async () => {
      const root = createTempDir()
      const linuxBin = join(root, 'linux-bin')
      const mntC = join(root, 'mnt-c')
      const winBin = join(mntC, 'tools')
      mkdirSync(linuxBin, { recursive: true })
      mkdirSync(winBin, { recursive: true })
      const pathEnv = `${linuxBin}:${winBin}`

      // Populate the opt-in negative cache as structured agent discovery does.
      expect(
        await resolveGuestNativeProgramAsync(
          'opencode-shim-test',
          { pathEnv, homePath: root, cacheNotFound: true },
          [mntC]
        )
      ).toBe('opencode-shim-test')

      // Now a Windows shim appears under the mounted Windows drive.
      writeExecutable(winBin, 'opencode-shim-test')

      // Default (non-opt-in) callers such as delete resolution must still detect and reject it.
      expect(
        await resolveGuestNativeProgramAsync('opencode-shim-test', { pathEnv, homePath: root }, [
          mntC
        ])
      ).toBeNull()
    }
  )
})
