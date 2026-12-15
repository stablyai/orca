import { describe, expect, it } from 'vitest'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import { ActivityMarkRegistry } from './activity-mark-registry'

function fakeStore() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only the three mark fields.
  let ui = {} as PersistedUIState
  const listeners = new Set<(ui: PersistedUIState) => void>()
  return {
    getUI: () => ui,
    // Main's pane remaps assign state.ui directly, with no change notice.
    writeWithoutNotice: (updates: Partial<PersistedUIState>) => {
      ui = { ...ui, ...updates }
    },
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

  it('keeps a pane remap written without a notice when a device then changes another key', () => {
    const store = fakeStore()
    const registry = new ActivityMarkRegistry(store)
    registry.apply({ acknowledgedAgentsByPaneKey: { 'tab:old': 10 } })
    const before = registry.readSince(undefined, undefined)
    store.writeWithoutNotice({ acknowledgedAgentsByPaneKey: { 'tab:new': 10 } })
    registry.apply({ acknowledgedAgentsByPaneKey: { other: 20 } })
    expect(store.getUI().acknowledgedAgentsByPaneKey).toEqual({ 'tab:new': 10, other: 20 })
    expect(registry.readSince(before.epoch, before.revision)).toMatchObject({
      marks: { acknowledgedAgentsByPaneKey: { 'tab:old': null, 'tab:new': 10, other: 20 } }
    })
  })

  it('evicts past the cap down to the low mark, oldest first, never an open pane or the key just written', () => {
    const store = fakeStore()
    const registry = new ActivityMarkRegistry(store)
    const reads: Record<string, number> = { open: 1 }
    for (let index = 0; index < 499; index += 1) {
      reads[`closed-${index}`] = 100 + index
    }
    registry.apply({ acknowledgedAgentsByPaneKey: reads })
    registry.apply({ acknowledgedAgentsByPaneKey: { added: 50 } }, ['open'])
    const kept = store.getUI().acknowledgedAgentsByPaneKey ?? {}
    expect(Object.keys(kept)).toHaveLength(450)
    expect(kept).toMatchObject({ open: 1, added: 50, 'closed-498': 598 })
    expect(kept).not.toHaveProperty('closed-0')
  })
})
