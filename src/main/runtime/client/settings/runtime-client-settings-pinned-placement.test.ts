import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { RuntimeClientSettingsController } from './runtime-client-settings'

// Keep settings.update tests off the real ~/.claude directory on CI runners with claude on PATH.
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

describe('settings.get showPinnedWorktreesInGroups', () => {
  const defaults = getDefaultSettings('/home/user')

  it('reports the desktop pinned placement the phone workspace list mirrors', () => {
    const get = (showPinnedWorktreesInGroups: boolean) =>
      new RuntimeClientSettingsController({
        getSettings: () => ({ ...defaults, showPinnedWorktreesInGroups })
      }).get().showPinnedWorktreesInGroups
    expect(get(true)).toBe(true)
    expect(get(false)).toBe(false)
  })

  it('leaves it out of settings.update replies so paired browsers keep their own', async () => {
    let stored: GlobalSettings = { ...defaults, showPinnedWorktreesInGroups: true }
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
    expect(Object.hasOwn(reply, 'showPinnedWorktreesInGroups')).toBe(false)
    expect(controller.get().showPinnedWorktreesInGroups).toBe(true)
  })
})
