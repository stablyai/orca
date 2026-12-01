import { describe, expect, it } from 'vitest'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import { ActivityMarkRegistry } from './activity-mark-registry'

function fakeStore() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only the three mark fields.
  let ui = {} as PersistedUIState
  const listeners = new Set<(ui: PersistedUIState) => void>()
  return {
    getUI: () => ui,
    updateUI: (updates: Partial<PersistedUIState>) => {
      ui = { ...ui, ...updates }
      listeners.forEach((listener) => listener(ui))
    },
    onUIChanged: (listener: (ui: PersistedUIState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

describe('ActivityMarkRegistry', () => {
  it('lets a device catch up with exactly what changed since its revision, deletions included', () => {
    const store = fakeStore()
    const registry = new ActivityMarkRegistry(store)
    registry.apply({ acknowledgedAgentsByPaneKey: { a: 10, b: 20 } })
    const first = registry.readSince(undefined, undefined)
    expect(first).toMatchObject({
      reset: true,
      marks: { acknowledgedAgentsByPaneKey: { a: 10, b: 20 } }
    })

    // Another device marks b unread; a whole-record write by an older client counts as well.
    registry.apply({
      acknowledgedAgentsByPaneKey: { b: null },
      manuallyUnreadTurnsByPaneKey: { b: 20 }
    })
    store.updateUI({ activityClearedAtByPaneKey: { c: 5 } })
    const caughtUp = registry.readSince(first.epoch, first.revision)
    expect(caughtUp).toMatchObject({
      reset: false,
      marks: {
        acknowledgedAgentsByPaneKey: { b: null },
        manuallyUnreadTurnsByPaneKey: { b: 20 },
        activityClearedAtByPaneKey: { c: 5 }
      }
    })
    expect(caughtUp).not.toHaveProperty('marks.acknowledgedAgentsByPaneKey.a')
    expect(registry.readSince(first.epoch, caughtUp.revision)).toMatchObject({ unchanged: true })
    // A device that read a different boot of this host starts over.
    expect(registry.readSince('other-epoch', caughtUp.revision)).toMatchObject({ reset: true })
  })
})
