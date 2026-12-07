import { win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'

const mocks = vi.hoisted(() => ({
  publish: vi.fn(async () => undefined),
  restore: vi.fn(async () => undefined),
  files: { entry: true, exe: false }
}))

vi.mock('../../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: mocks.publish
}))
vi.mock('../../agent-hooks/installation/scripts/managed-hook-script-refresh', () => ({
  restoreManagedScript: mocks.restore,
  scriptStillExists: async (path: string) =>
    path.endsWith('.exe') ? mocks.files.exe : mocks.files.entry
}))

import { getInstalledManagedEventHookForms, getManagedEventHook } from './claude-managed-event-hook'
import { getClaudeManagedHookPlan } from './claude-managed-hook-events'
import {
  applyManagedHooks,
  CLAUDE_HOOK_SETTINGS,
  findManagedEventHookForms,
  removeManagedHooks
} from './hook-settings'
import { hooksRegisteredIn, refreshWindowsClaudeHookFiles } from './windows-hook-files'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const agentHooks = win32.join('C:\\Users\\dev', '.orca', 'agent-hooks')
const entryPath = win32.join(agentHooks, 'claude-hook.cmd')
const exePath = win32.join(agentHooks, 'orca-agent-hook.exe')
const plan = getClaudeManagedHookPlan('2.1.139')
const events = plan.install.map((event) => event.eventName)

// The same question ClaudeHookService.getStatus answers with `managedHooksPresent`.
function registers(config: HooksConfig): boolean {
  return (
    findManagedEventHookForms(config, events, (eventName) =>
      getInstalledManagedEventHookForms(eventName, entryPath, CLAUDE_HOOK_SETTINGS, exePath)
    ).matchedForms.length > 0
  )
}

describe('refreshWindowsClaudeHookFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.files.entry = true
    mocks.files.exe = false
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  // Built per test: the entry's form depends on the stubbed platform.
  const install = (): HooksConfig =>
    applyManagedHooks(
      {},
      (eventName) =>
        getManagedEventHook(eventName, entryPath, CLAUDE_HOOK_SETTINGS, exePath, {
          execForm: true
        }),
      'claude-hook.cmd',
      plan,
      false
    )

  // Exec-form entries launch the exe directly, so a deleted or quarantined copy fails every event.
  it('restores a missing hook exe while settings still register the hook', async () => {
    const installed = install()

    await refreshWindowsClaudeHookFiles(entryPath, 'payload', () => registers(installed))

    expect(mocks.publish).toHaveBeenCalledWith(exePath, { createMissing: true })
    expect(mocks.restore).toHaveBeenCalledTimes(2)
  })

  // Uninstall leaves claude-hook.cmd on disk, so the entry script alone proves nothing.
  it('does not recreate the exe after the hooks were removed', async () => {
    const installed = install()
    const removed = removeManagedHooks(installed, 'claude-hook.cmd').config
    expect(registers(installed)).toBe(true)

    await refreshWindowsClaudeHookFiles(entryPath, 'payload', () => registers(removed))

    expect(registers(removed)).toBe(false)
    expect(mocks.publish).toHaveBeenCalledWith(exePath, { createMissing: false })
  })

  it('creates nothing when Orca never installed the entry', async () => {
    mocks.files.entry = false

    await refreshWindowsClaudeHookFiles(entryPath, 'payload', () => true)

    expect(mocks.publish).toHaveBeenCalledWith(exePath, { createMissing: false })
    expect(mocks.restore).not.toHaveBeenCalled()
  })

  // Reading every settings file at each startup costs sync I/O the common case never needs.
  it('does not read the settings while the exe is present', async () => {
    mocks.files.exe = true
    const registered = vi.fn(() => true)

    await refreshWindowsClaudeHookFiles(entryPath, 'payload', registered)

    expect(registered).not.toHaveBeenCalled()
    expect(mocks.publish).toHaveBeenCalledWith(exePath, { createMissing: false })
    expect(mocks.restore).toHaveBeenCalledTimes(2)
  })

  it('finishes the refresh and warns once when registration cannot be confirmed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await refreshWindowsClaudeHookFiles(entryPath, 'payload', () => {
      throw new Error('settings.json locked')
    })
    await refreshWindowsClaudeHookFiles(entryPath, 'payload', () => null)

    expect(mocks.publish).toHaveBeenNthCalledWith(1, exePath, { createMissing: false })
    expect(mocks.publish).toHaveBeenNthCalledWith(2, exePath, { createMissing: false })
    expect(mocks.restore).toHaveBeenCalledTimes(4)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})

describe('hooksRegisteredIn', () => {
  const status = (state: AgentHookInstallStatus['state'], managedHooksPresent: boolean) => ({
    agent: 'claude' as const,
    state,
    configPath: 'settings.json',
    managedHooksPresent,
    detail: null
  })

  it('is true when any settings file registers the hook, even beside an unreadable one', () => {
    expect(hooksRegisteredIn([status('error', false), status('installed', true)])).toBe(true)
  })

  it('is unknown when none registers it and one could not be read', () => {
    expect(hooksRegisteredIn([status('not_installed', false), status('error', false)])).toBeNull()
  })

  it('is false when every settings file was read and none registers it', () => {
    expect(hooksRegisteredIn([status('not_installed', false)])).toBe(false)
  })
})
