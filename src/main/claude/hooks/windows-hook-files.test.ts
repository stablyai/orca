import { win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'

const mocks = vi.hoisted(() => ({
  publish: vi.fn(async () => undefined),
  restore: vi.fn(async () => undefined),
  entryExists: vi.fn(async () => true)
}))

vi.mock('../../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: mocks.publish
}))
vi.mock('../../agent-hooks/installation/scripts/managed-hook-script-refresh', () => ({
  restoreManagedScript: mocks.restore,
  scriptStillExists: mocks.entryExists
}))

import { getInstalledManagedEventHookForms, getManagedEventHook } from './claude-managed-event-hook'
import { getClaudeManagedHookPlan } from './claude-managed-hook-events'
import {
  applyManagedHooks,
  CLAUDE_HOOK_SETTINGS,
  findManagedEventHookForms,
  removeManagedHooks
} from './hook-settings'
import { refreshWindowsClaudeHookFiles } from './windows-hook-files'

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
    mocks.entryExists.mockResolvedValueOnce(false)

    await refreshWindowsClaudeHookFiles(entryPath, 'payload', () => true)

    expect(mocks.publish).toHaveBeenCalledWith(exePath, { createMissing: false })
    expect(mocks.restore).not.toHaveBeenCalled()
  })
})
