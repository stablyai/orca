import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

import { getManagedScript, getWindowsWrapperScript } from './hook-script'
import { AntigravityHookService } from './hook-service'
import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'
import { getAntigravityTuiStateScript } from './tui-state-script'

const originalPlatform = process.platform
const scriptPath = (): string => join(home.dir, '.orca', 'agent-hooks', 'antigravity-hook.cmd')
const tuiStateScriptPath = (): string =>
  join(home.dir, '.orca', 'agent-hooks', 'antigravity-tui-state.cmd')

beforeEach(() => {
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
  home.dir = mkdtempSync(join(tmpdir(), 'antigravity-runtime-path-'))
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  rmSync(home.dir, { recursive: true, force: true })
})

describe('AntigravityHookService Windows runtime path', () => {
  // #52542: resolving the path verifies the relocated daemon host, so skip it when nothing is installed.
  it('does not resolve the runtime path when no managed script is installed', async () => {
    const service = new AntigravityHookService()
    const provider = vi.fn(async () => 'C:\\relocated\\Orca.exe')
    service.setWindowsRuntimePathProvider(provider)

    await service.refreshManagedScripts()

    expect(provider).not.toHaveBeenCalled()
  })

  it('refreshes an orphaned Windows event wrapper without creating the core script or resolving runtime path', async () => {
    const wrapperPath = join(home.dir, '.orca', 'agent-hooks', 'antigravity-pre-tool-use.cmd')
    mkdirSync(join(home.dir, '.orca', 'agent-hooks'), { recursive: true })
    writeFileSync(
      wrapperPath,
      '@echo off\r\nif /I "%ORCA_ANTIGRAVITY_EVENT%"=="PreToolUse" (\r\n  echo {"decision":"ask"}\r\n)\r\n'
    )
    const service = new AntigravityHookService()
    const provider = vi.fn(async () => 'C:\\relocated\\Orca.exe')
    service.setWindowsRuntimePathProvider(provider)

    await service.refreshManagedScripts()

    expect(readFileSync(wrapperPath, 'utf8')).toBe(getWindowsWrapperScript('PreToolUse'))
    expect(existsSync(scriptPath())).toBe(false)
    expect(provider).not.toHaveBeenCalled()
  })

  it('keeps current Windows core scripts untouched without resolving runtime path when lookup is disabled', async () => {
    const relocatedPath = 'C:\\relocated\\100%\\Orca.exe'
    const currentCore = getManagedScript('local', relocatedPath)
    const currentTui = getAntigravityTuiStateScript('local', relocatedPath)
    mkdirSync(join(home.dir, '.orca', 'agent-hooks'), { recursive: true })
    writeFileSync(scriptPath(), currentCore)
    writeFileSync(tuiStateScriptPath(), currentTui)
    const service = new AntigravityHookService()
    const provider = vi.fn(async () => 'C:\\other\\Orca.exe')
    service.setWindowsRuntimePathProvider(provider)

    await service.refreshManagedScripts({ resolveWindowsRuntimePath: false })

    expect(readFileSync(scriptPath(), 'utf8')).toContain(
      'set "ORCA_AGENT_HOOK_NODE=C:\\relocated\\100%%\\Orca.exe"'
    )
    expect(readFileSync(tuiStateScriptPath(), 'utf8')).toContain(
      'set "ORCA_AGENT_HOOK_NODE=C:\\relocated\\100%%\\Orca.exe"'
    )
    expect(provider).not.toHaveBeenCalled()
  })

  it('repairs a stale Windows core script without resolving runtime path when lookup is disabled', async () => {
    mkdirSync(join(home.dir, '.orca', 'agent-hooks'), { recursive: true })
    writeFileSync(
      scriptPath(),
      '@echo off\r\nif /I "%ORCA_ANTIGRAVITY_EVENT%"=="PreToolUse" (\r\n  echo {"decision":"ask"}\r\n)\r\n'
    )
    const service = new AntigravityHookService()
    const provider = vi.fn(async () => 'C:\\relocated\\Orca.exe')
    service.setWindowsRuntimePathProvider(provider)

    await service.refreshManagedScripts({ resolveWindowsRuntimePath: false })

    const repairedCore = readFileSync(scriptPath(), 'utf8')
    expect(repairedCore).not.toContain('"decision":"ask"')
    expect(repairedCore).toContain(
      `set "ORCA_AGENT_HOOK_NODE=${process.execPath.replaceAll('%', '%%')}"`
    )
    expect(provider).not.toHaveBeenCalled()
  })

  it('writes the resolved runtime path into an installed managed script', async () => {
    mkdirSync(join(home.dir, '.orca', 'agent-hooks'), { recursive: true })
    writeFileSync(scriptPath(), '@echo off\r\n')
    const service = new AntigravityHookService()
    service.setWindowsRuntimePathProvider(async () => 'C:\\relocated\\Orca.exe')

    await service.refreshManagedScripts()

    expect(readFileSync(scriptPath(), 'utf8')).toContain(
      'set "ORCA_AGENT_HOOK_NODE=C:\\relocated\\Orca.exe"'
    )
  })

  // A disable that lands while the runtime path resolves must not be undone by the install's write.
  it('does not write hooks.json when hooks are disabled while the runtime path resolves', async () => {
    const service = new AntigravityHookService()
    let enabled = true
    service.setWindowsRuntimePathProvider(async () => {
      enabled = false
      return 'C:\\relocated\\Orca.exe'
    })

    await service.install({ shouldContinue: () => enabled })

    expect(existsSync(join(home.dir, '.gemini', 'config', 'hooks.json'))).toBe(false)
  })

  it('writes hooks.json when hooks stay enabled', async () => {
    const service = new AntigravityHookService()
    service.setWindowsRuntimePathProvider(async () => 'C:\\relocated\\Orca.exe')

    await service.install({ shouldContinue: () => true })

    expect(existsSync(join(home.dir, '.gemini', 'config', 'hooks.json'))).toBe(true)
  })
})
