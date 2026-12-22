import { expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { getPersistedUI } from './ui-state-read'
import { updatePersistedUI } from './ui-state-update'

it('saves a usage machine pick, clears it with null, and drops junk to follow', () => {
  const state = getDefaultPersistedState('/profile')
  const update = (updates: Partial<PersistedUIState>) =>
    updatePersistedUI(
      {
        state,
        removeRetainedBlob: () => {},
        setActiveView: () => false,
        getUI: () => state.ui,
        scheduleSave: () => {},
        notifyUIChanged: () => {}
      },
      updates
    )
  const read = () => getPersistedUI(state, state.ui.activeView)

  expect(read().usageMachine).toBeNull()
  update({ usageMachine: 'runtime:build-box' })
  update({ statusBarUsageMode: 'verbose' })
  expect(read().usageMachine).toBe('runtime:build-box')
  update({ usageMachine: null })
  expect(read().usageMachine).toBeNull()

  for (const junk of ['ssh:box', 'nonsense', 42]) {
    Reflect.set(state.ui, 'usageMachine', junk)
    expect(read().usageMachine).toBeNull()
  }
})

it('saves a usage order pick, announces it, and reads an unknown order as Least left', () => {
  const state = getDefaultPersistedState('/profile')
  const scheduleSave = vi.fn()
  const notifyUIChanged = vi.fn()
  const update = (updates: Partial<PersistedUIState>) =>
    updatePersistedUI(
      {
        state,
        removeRetainedBlob: () => {},
        setActiveView: () => false,
        getUI: () => state.ui,
        scheduleSave,
        notifyUIChanged
      },
      updates
    )
  const read = () => getPersistedUI(state, state.ui.activeView)

  expect(read().usageOrder).toBe('least-left')
  update({ usageOrder: 'soonest-reset' })
  // Why: the change notice is what main broadcasts to the other windows.
  expect(scheduleSave).toHaveBeenCalledTimes(1)
  expect(notifyUIChanged).toHaveBeenCalledTimes(1)
  update({ statusBarUsageMode: 'verbose' })
  expect(read().usageOrder).toBe('soonest-reset')

  const junkUpdate: Partial<PersistedUIState> = {}
  Reflect.set(junkUpdate, 'usageOrder', 'newest-first')
  update(junkUpdate)
  expect(state.ui.usageOrder).toBe('least-left')
  expect(read().usageOrder).toBe('least-left')

  for (const junk of ['newest-first', 42, null]) {
    Reflect.set(state.ui, 'usageOrder', junk)
    expect(read().usageOrder).toBe('least-left')
  }
})
