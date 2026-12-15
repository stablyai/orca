import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { ActivityMarkRegistry } from '../../runtime/client/activity-marks/activity-mark-registry'
import { updatePersistedUI } from './ui-state-update'

afterEach(() => vi.restoreAllMocks())

it('bounds legacy whole-record reads before persistence and host publication', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_000)
  const state = getDefaultPersistedState('/profile')
  const listeners = new Set<(ui: typeof state.ui) => void>()
  const store = {
    getUI: () => state.ui,
    updateUI: (updates: Partial<typeof state.ui>) =>
      updatePersistedUI(
        {
          state,
          removeRetainedBlob: () => {},
          setActiveView: () => false,
          getUI: () => state.ui,
          scheduleSave: () => {},
          notifyUIChanged: () => listeners.forEach((listener) => listener(state.ui))
        },
        updates
      ),
    onUIChanged: (listener: (ui: typeof state.ui) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  const registry = new ActivityMarkRegistry(store)
  store.updateUI({ acknowledgedAgentsByPaneKey: { future: 2_000, valid: 400 } })
  expect(state.ui.acknowledgedAgentsByPaneKey).toEqual({ future: 1_000, valid: 400 })
  expect(registry.marks().acknowledgedAgentsByPaneKey).toEqual({ future: 1_000, valid: 400 })
  registry.apply({ acknowledgedAgentsByPaneKey: { future: 500, valid: 300 } })
  expect(state.ui.acknowledgedAgentsByPaneKey).toEqual({ future: 1_000, valid: 400 })

  state.ui.acknowledgedAgentsByPaneKey = { restored: 2_000 }
  expect(new ActivityMarkRegistry(store).marks().acknowledgedAgentsByPaneKey).toEqual({
    restored: 1_000
  })
  expect(state.ui.acknowledgedAgentsByPaneKey).toEqual({ restored: 1_000 })
})
