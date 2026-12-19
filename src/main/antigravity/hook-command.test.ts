import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir, default: { ...os, homedir: () => home.dir } }
})
vi.mock('../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: vi.fn(async () => {})
}))

import { buildWindowsGuardedCmdHookCommand } from '../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
import { ANTIGRAVITY_EVENTS, getAntigravityNoOpStdout } from './hook-events'
import { AntigravityHookService } from './hook-service'

const originalPlatform = process.platform
const originalSystemRoot = process.env.SystemRoot
const configPath = (): string => join(home.dir, '.gemini', 'config', 'hooks.json')

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'orca-agy-hook-cmd-'))
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  if (originalSystemRoot === undefined) {
    delete process.env.SystemRoot
  } else {
    process.env.SystemRoot = originalSystemRoot
  }
  rmSync(home.dir, { recursive: true, force: true })
})

describe('Antigravity Windows hook commands (#73791)', () => {
  it.skipIf(process.platform !== 'win32')(
    'writes bare .cmd paths on install and upgrades guarded cmd.exe entries on refresh when scripts exist',
    async () => {
      process.env.SystemRoot = 'C:\\Windows'
      const service = new AntigravityHookService()
      service.setWindowsRuntimePathProvider(async () => 'C:\\Orca\\Orca.exe')
      const preToolWrapper = join(home.dir, '.orca', 'agent-hooks', 'antigravity-pre-tool-use.cmd')
      const stopWrapper = join(home.dir, '.orca', 'agent-hooks', 'antigravity-stop.cmd')
      const expectedPreTool = preToolWrapper.replaceAll('\\', '/')
      const expectedStop = stopWrapper.replaceAll('\\', '/')

      expect((await service.install()).state).toBe('installed')
      const installed = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(installed.PreToolUse[0].hooks[0].command).toBe(expectedPreTool)
      expect(installed.Stop[0].command).toBe(expectedStop)

      const guardedBundle: Record<string, unknown> = {}
      for (const event of ANTIGRAVITY_EVENTS) {
        const wrapper = join(home.dir, '.orca', 'agent-hooks', event.windowsWrapperFileName)
        const guarded = buildWindowsGuardedCmdHookCommand(wrapper, {
          fallbackJsonObject: getAntigravityNoOpStdout(event.eventName) !== undefined
        })
        expect(guarded).not.toBeNull()
        guardedBundle[event.eventName] =
          event.schema === 'tool'
            ? [{ matcher: '*', hooks: [{ type: 'command', command: guarded, timeout: 30 }] }]
            : [{ type: 'command', command: guarded, timeout: 30 }]
      }
      mkdirSync(dirname(configPath()), { recursive: true })
      writeFileSync(configPath(), `${JSON.stringify({ 'orca-status': guardedBundle })}\n`)
      expect(service.getStatus()).toMatchObject({ state: 'partial', managedHooksPresent: true })

      await service.refreshManagedScripts()
      const refreshed = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(refreshed.PreToolUse[0].hooks[0].command).toBe(expectedPreTool)
      expect(refreshed.Stop[0].command).toBe(expectedStop)
      expect(service.getStatus()).toMatchObject({ state: 'installed', managedHooksPresent: true })

      expect(await service.remove()).toMatchObject({
        state: 'not_installed',
        managedHooksPresent: false
      })
    }
  )

  it('uses encoded PowerShell without ReadToEnd for spaced Windows paths', async () => {
    const previousHome = home.dir
    const spacedDir = mkdtempSync(join(tmpdir(), 'orca agy spaced '))
    try {
      home.dir = spacedDir
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      const service = new AntigravityHookService()
      service.setWindowsRuntimePathProvider(async () => 'C:\\Orca\\Orca.exe')

      expect((await service.install()).state).toBe('installed')
      const installed = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      const preToolCmd: string = installed.PreToolUse[0].hooks[0].command
      const match = preToolCmd.match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i)
      expect(match).not.toBeNull()
      const decoded = Buffer.from(match![1], 'base64').toString('utf16le')
      expect(decoded).toContain('Test-Path -LiteralPath')
      expect(decoded).not.toContain('ReadToEnd')
    } finally {
      home.dir = previousHome
      rmSync(spacedDir, { recursive: true, force: true })
    }
  })
})
