import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../../../shared/orca-profiles/constants'
import { omitPairingLocalUiFields } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import { UiUpdate } from '../../../../../shared/rpc-contract/client-ui/client-ui-params'
import { getPersistedUI } from '../../../../persistence/applying-settings/ui-state-read'
import { updatePersistedUI } from '../../../../persistence/applying-settings/ui-state-update'

describe('workspaceBoardHideMainWorktrees persistence and RPC schema', () => {
  it('defaults older saved profiles missing workspaceBoardHideMainWorktrees to false and round-trips updates through UiUpdate', () => {
    const state = getDefaultPersistedState('/profile')
    delete state.ui.workspaceBoardHideMainWorktrees

    expect(getPersistedUI(state, 'terminal').workspaceBoardHideMainWorktrees).toBe(false)

    const parsedEnable = omitPairingLocalUiFields(
      UiUpdate.parse({ workspaceBoardHideMainWorktrees: true })
    )
    expect(parsedEnable).toEqual({ workspaceBoardHideMainWorktrees: true })

    let saveCount = 0
    const operations = {
      state,
      removeRetainedBlob: () => {},
      setActiveView: () => false,
      getUI: () => getPersistedUI(state, 'terminal'),
      scheduleSave: () => {
        saveCount += 1
      },
      notifyUIChanged: () => {}
    }

    updatePersistedUI(operations, parsedEnable)
    expect(saveCount).toBe(1)
    expect(getPersistedUI(state, 'terminal').workspaceBoardHideMainWorktrees).toBe(true)

    // Unrelated updates preserve the enabled board toggle.
    updatePersistedUI(operations, { sidebarOpen: false })
    expect(getPersistedUI(state, 'terminal').workspaceBoardHideMainWorktrees).toBe(true)

    const parsedDisable = omitPairingLocalUiFields(
      UiUpdate.parse({ workspaceBoardHideMainWorktrees: false })
    )
    updatePersistedUI(operations, parsedDisable)
    expect(getPersistedUI(state, 'terminal').workspaceBoardHideMainWorktrees).toBe(false)
  })
})
