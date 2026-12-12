import { expect, it } from 'vitest'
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
    state.ui.usageMachine = junk as PersistedUIState['usageMachine']
    expect(read().usageMachine).toBeNull()
  }
})
