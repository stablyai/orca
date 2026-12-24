import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { getPersistedUI } from './ui-state-read'
import { updatePersistedUI } from './ui-state-update'

function profile() {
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
  return { state, update, read }
}

it('saves a usage machine pick, clears it with null, and drops junk to follow', () => {
  const { state, update, read } = profile()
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

it('keeps a saved Detailed choice for an older version to read back', () => {
  const { state, update, read } = profile()
  state.ui.statusBarUsageMode = 'verbose'
  state.ui.statusBarCompactChangeNoticeDismissed = false

  update({ usagePercentageDisplay: 'remaining' })

  expect(state.ui.statusBarUsageMode).toBe('verbose')
  expect(state.ui.statusBarCompactChangeNoticeDismissed).toBe(false)
  expect(read().statusBarUsageMode).toBe('verbose')
})
