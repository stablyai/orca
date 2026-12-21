import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { RuntimeClientSettingsController } from './runtime-client-settings'

// Keep settings.update tests off the real ~/.claude directory on CI runners with claude on PATH.
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

type StoredSettings = ReturnType<RuntimeStore['getSettings']>

function settingsGet(settings: StoredSettings) {
  return new RuntimeClientSettingsController({ getSettings: () => settings }).get()
}

describe('settings.get terminalScrollOnUserInput', () => {
  const defaults = getDefaultSettings('/home/user')

  it('reports the desktop Scroll to Bottom on Input setting to paired clients', () => {
    const off = settingsGet({ ...defaults, terminalScrollOnUserInput: false })
    const on = settingsGet({ ...defaults, terminalScrollOnUserInput: true })
    expect(off.terminalScrollOnUserInput).toBe(false)
    expect(on.terminalScrollOnUserInput).toBe(true)
  })

  it('reports on when the stored setting is missing', () => {
    const { terminalScrollOnUserInput: _omitted, ...stored } = defaults
    expect(settingsGet(stored).terminalScrollOnUserInput).toBe(true)
  })

  it('leaves it out of settings.update replies so paired browsers keep their own', async () => {
    let stored: GlobalSettings = {
      ...defaults,
      terminalScrollOnUserInput: false,
      terminalAgentExitResumePrompt: true
    }
    const controller = new RuntimeClientSettingsController({
      getSettings: () => stored,
      updateSettings: (updates: Partial<GlobalSettings>) => {
        stored = { ...stored, ...updates }
        return stored
      },
      runDurableMutation: vi.fn()
    })
    const reply = await controller.update({ machineName: 'server' })
    expect(reply.machineName).toBe('server')
    expect(Object.hasOwn(reply, 'terminalScrollOnUserInput')).toBe(false)
    // A browser that turned the exit offer off keeps it off whatever this host's value.
    expect(Object.hasOwn(reply, 'terminalAgentExitResumePrompt')).toBe(false)
    expect(controller.get().terminalScrollOnUserInput).toBe(false)
  })
})
