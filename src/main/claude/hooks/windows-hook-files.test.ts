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
import { PROFILE_AT_DEFAULT_HOME_DETAIL } from './claude-profile-hook-target'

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
})

// The warning is once per process, so each case loads a fresh module.
describe('refreshWindowsClaudeHookFiles warning when registration is unconfirmed', () => {
  let refresh: typeof refreshWindowsClaudeHookFiles
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.files.entry = true
    mocks.files.exe = false
    vi.resetModules()
    ;({ refreshWindowsClaudeHookFiles: refresh } = await import('./windows-hook-files'))
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => warn.mockRestore())

  it('finishes the refresh and warns once when the check throws', async () => {
    const throwing = (): boolean => {
      throw new Error('settings.json locked')
    }

    await refresh(entryPath, 'payload', throwing)
    await refresh(entryPath, 'payload', throwing)

    expect(mocks.publish).toHaveBeenCalledWith(exePath, { createMissing: false })
    expect(mocks.restore).toHaveBeenCalledTimes(4)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('warns when no readable settings file registers the hook but one is unreadable', async () => {
    await refresh(entryPath, 'payload', () => null)

    expect(mocks.publish).toHaveBeenCalledWith(exePath, { createMissing: false })
    expect(mocks.restore).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('does not warn when registration is confirmed as %s', async (answer) => {
    await refresh(entryPath, 'payload', () => answer)

    expect(mocks.publish).toHaveBeenCalledWith(exePath, { createMissing: answer })
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('hooksRegisteredIn', () => {
  const status = (
    state: AgentHookInstallStatus['state'],
    managedHooksPresent: boolean,
    detail: string | null = null
  ): AgentHookInstallStatus => ({
    agent: 'claude',
    state,
    configPath: 'settings.json',
    managedHooksPresent,
    detail
  })

  // A profile refused for resolving to the default home was read; it is not unreadable.
  it('is false, not unknown, beside a profile refused as the default home', () => {
    expect(
      hooksRegisteredIn([
        status('not_installed', false),
        status('error', false, PROFILE_AT_DEFAULT_HOME_DETAIL)
      ])
    ).toBe(false)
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
