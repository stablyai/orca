import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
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
})
