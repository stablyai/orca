import { describe, expect, it } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { updateSettings } from '../../../persistence/applying-settings/settings-update'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { RuntimeClientSettingsController } from './runtime-client-settings'

describe('RuntimeClientSettingsController.get', () => {
  it('reports a deliberately emptied hidden-agents list as customized', () => {
    const store = {
      getSettings: () => ({ disabledTuiAgents: [], disabledTuiAgentsCustomized: true })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: get() only reads getSettings.
    const controller = new RuntimeClientSettingsController(store as never)
    expect(controller.get().disabledTuiAgentsCustomized).toBe(true)
  })
})

describe('RuntimeClientSettingsController.mutateAgentLaunch', () => {
  it('keeps an uncustomized host uncustomized when hiding an agent fails to save', async () => {
    const state: {
      settings: Pick<GlobalSettings, 'disabledTuiAgents' | 'disabledTuiAgentsCustomized'>
      repos: []
    } = {
      settings: { disabledTuiAgents: [] },
      repos: []
    }
    const operations = {
      state,
      bumpLocalWorktreeScanGeneration: () => {},
      removeRetainedBlob: () => {},
      scheduleSave: () => {},
      notifySettingsChanged: () => {}
    }
    const store = withDurableRuntimeStore({
      getSettings: () => state.settings,
      updateSettings: (updates: Partial<GlobalSettings>) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mutateAgentLaunch only needs the settings object this test owns.
        updateSettings(operations as never, updates, { notifyListeners: false })
      },
      flushOrThrow: () => {
        throw new Error('disk full')
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the durable store supplies the three methods mutateAgentLaunch calls.
    const controller = new RuntimeClientSettingsController(store as never)
    await expect(
      controller.mutateAgentLaunch({ type: 'availability', agent: 'claude', enabled: false })
    ).rejects.toThrow('disk full')
    expect(state.settings.disabledTuiAgents).toEqual([])
    expect(state.settings.disabledTuiAgentsCustomized).toBeUndefined()
  })
})
