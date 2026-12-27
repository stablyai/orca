import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir, default: { ...os, homedir: () => home.dir } }
})
vi.mock('../../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: vi.fn(async () => {})
}))

import { buildWindowsGuardedCmdHookCommand } from '../../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
import { WINDOWS_CMD_SAFE_PATH } from '../../agent-hooks/installation/commands/windows-hook-command'
import { ANTIGRAVITY_EVENTS, getAntigravityNoOpStdout } from './hook-events'
import { AntigravityHookService } from './hook-service'

const originalPlatform = process.platform
const originalSystemRoot = process.env.SystemRoot
const WINDOWS_DRIVE_LETTER_PATH = /^[A-Za-z]:\\/
const SAFE_WINDOWS_CMD_FILE_PATH = /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*[A-Za-z0-9_.~-]+$/
const configPath = (): string => join(home.dir, '.gemini', 'config', 'hooks.json')

function isCmdSafeWindowsPath(path: string): boolean {
  return (
    WINDOWS_DRIVE_LETTER_PATH.test(path) &&
    WINDOWS_CMD_SAFE_PATH.test(path) &&
    SAFE_WINDOWS_CMD_FILE_PATH.test(path)
  )
}

function createCmdSafeWindowsTempDir(): string {
  const systemDrive = process.env.SystemDrive ?? ''
  const driveRoot = /^[A-Za-z]:$/.test(systemDrive) ? `${systemDrive}\\` : 'C:\\'
  const candidates = [tmpdir(), process.env.PUBLIC, join(driveRoot, 'Temp'), driveRoot].filter(
    (dir): dir is string => typeof dir === 'string' && dir.length > 0
  )

  for (const candidate of candidates) {
    if (!isCmdSafeWindowsPath(join(candidate, 'orca-agy-hook-cmd-probe'))) {
      continue
    }
    try {
      const dir = mkdtempSync(join(candidate, 'orca-agy-hook-cmd-'))
      if (isCmdSafeWindowsPath(dir)) {
        return dir
      }
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Try the next cmd-safe root if a candidate is missing or not writable.
    }
  }
  throw new Error('Could not create a cmd-safe temporary directory on Windows')
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  if (originalSystemRoot === undefined) {
    delete process.env.SystemRoot
  } else {
    process.env.SystemRoot = originalSystemRoot
  }
  if (home.dir) {
    rmSync(home.dir, { recursive: true, force: true })
    home.dir = ''
  }
})

describe('Antigravity Windows hook commands (#73791)', () => {
  it.skipIf(process.platform !== 'win32')(
    'writes bare .cmd paths on install and upgrades guarded cmd.exe entries on refresh when scripts exist',
    async () => {
      home.dir = createCmdSafeWindowsTempDir()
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

  it.skipIf(process.platform !== 'win32')(
    'keeps bare .cmd registrations when core scripts are missing and wrappers survive, repairing once a wrapper is removed',
    async () => {
      home.dir = createCmdSafeWindowsTempDir()
      process.env.SystemRoot = 'C:\\Windows'
      const service = new AntigravityHookService()
      service.setWindowsRuntimePathProvider(async () => 'C:\\Orca\\Orca.exe')
      const hooksDir = join(home.dir, '.orca', 'agent-hooks')
      const preToolWrapper = join(hooksDir, 'antigravity-pre-tool-use.cmd')
      const stopWrapper = join(hooksDir, 'antigravity-stop.cmd')
      const expectedPreTool = preToolWrapper.replaceAll('\\', '/')
      const expectedStop = stopWrapper.replaceAll('\\', '/')

      expect((await service.install()).state).toBe('installed')
      rmSync(join(hooksDir, 'antigravity-hook.cmd'), { force: true })
      rmSync(join(hooksDir, 'antigravity-tui-state.cmd'), { force: true })

      await service.refreshManagedScripts()
      const afterCoreMissing = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(afterCoreMissing.PreToolUse[0].hooks[0].command).toBe(expectedPreTool)
      expect(afterCoreMissing.Stop[0].command).toBe(expectedStop)

      rmSync(preToolWrapper, { force: true })
      await service.refreshManagedScripts()
      const afterWrapperMissing = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(afterWrapperMissing.PreToolUse[0].hooks[0].command).toMatch(/if exist /i)
      expect(afterWrapperMissing.Stop[0].command).toBe(expectedStop)
    }
  )

  it('uses encoded PowerShell without ReadToEnd for spaced Windows paths', async () => {
    home.dir = mkdtempSync(join(tmpdir(), 'orca agy spaced '))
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
  })
})
