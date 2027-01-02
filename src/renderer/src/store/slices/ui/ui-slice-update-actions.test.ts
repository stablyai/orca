import { afterEach, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import type { AppState } from '@/store/types'
import { createUiUpdateActions } from './ui-slice-update-actions'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('clears a failed check without using up its nudge, and keeps a downloaded update retryable', () => {
  const dismissNudge = vi.fn().mockResolvedValue(undefined)
  const setUi = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('window', {
    api: {
      updater: { dismissAvailableUpdate: vi.fn().mockResolvedValue(undefined), dismissNudge },
      ui: { set: setUi }
    }
  })
  const store = createStore<AppState>()((set, get) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the update actions of this partial slice run.
    return createUiUpdateActions(set, get) as unknown as AppState
  })
  const { setUpdateStatus, dismissUpdate } = store.getState()

  setUpdateStatus({ state: 'error', message: 'Network timeout', activeNudgeId: 'nudge-1' })
  dismissUpdate()
  expect(store.getState().updateStatus).toEqual({ state: 'idle' })
  expect(dismissNudge).not.toHaveBeenCalled()
  expect(setUi).not.toHaveBeenCalled()

  const installFailed: UpdateStatus = {
    state: 'error',
    message: 'Could not prepare the session for restart.',
    version: '1.6.0',
    failurePhase: 'install',
    retryAction: 'install'
  }
  setUpdateStatus(installFailed)
  dismissUpdate()
  expect(store.getState().updateStatus).toEqual(installFailed)
  expect(store.getState().retainedUpdateTarget).toEqual({ version: '1.6.0', source: undefined })
})
