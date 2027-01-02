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

function createUpdateStore() {
  const dismissAvailableUpdate = vi.fn().mockResolvedValue(undefined)
  const dismissNudge = vi.fn().mockResolvedValue(undefined)
  const setUi = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('window', {
    api: {
      updater: { dismissAvailableUpdate, dismissNudge },
      ui: { set: setUi }
    }
  })
  const store = createStore<AppState>()((set, get) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the update actions of this partial slice run.
    return createUiUpdateActions(set, get) as unknown as AppState
  })
  return { store, dismissAvailableUpdate, dismissNudge, setUi }
}

it('does not dismiss a version or nudge when a closed error races with downloading', () => {
  const { store, dismissAvailableUpdate, dismissNudge, setUi } = createUpdateStore()
  const { setUpdateStatus, dismissUpdate } = store.getState()

  const closedError: UpdateStatus = {
    state: 'error',
    message: 'Network timeout',
    failurePhase: 'download',
    version: '1.6.0',
    activeNudgeId: 'nudge-1'
  }
  const downloading: UpdateStatus = {
    state: 'downloading',
    percent: 20,
    version: '1.6.0',
    activeNudgeId: 'nudge-1'
  }
  setUpdateStatus(closedError)
  setUpdateStatus(downloading)
  dismissUpdate(undefined, closedError)

  expect(store.getState().updateStatus).toEqual(downloading)
  expect(store.getState().dismissedUpdateVersion).toBeNull()
  expect(setUi).not.toHaveBeenCalled()
  expect(dismissNudge).not.toHaveBeenCalled()
  expect(dismissAvailableUpdate).not.toHaveBeenCalled()
})

it('preserves prior dismissedUpdateVersion when a closed error races with checking', () => {
  const { store, dismissAvailableUpdate, dismissNudge, setUi } = createUpdateStore()
  const { setUpdateStatus, dismissUpdate } = store.getState()

  setUpdateStatus({ state: 'available', version: '1.5.0', changelog: null })
  dismissUpdate()
  vi.clearAllMocks()

  const closedError: UpdateStatus = {
    state: 'error',
    message: 'Network timeout',
    failurePhase: 'download',
    version: '1.6.0'
  }
  const checking: UpdateStatus = { state: 'checking', userInitiated: true }
  setUpdateStatus(closedError)
  setUpdateStatus(checking)
  dismissUpdate(undefined, closedError)

  expect(store.getState().updateStatus).toEqual(checking)
  expect(store.getState().dismissedUpdateVersion).toBe('1.5.0')
  expect(store.getState().updateUserInitiatedCycle).toBe(true)
  expect(setUi).not.toHaveBeenCalled()
  expect(dismissNudge).not.toHaveBeenCalled()
  expect(dismissAvailableUpdate).not.toHaveBeenCalled()
})

it('does not clear a replacement error object when closing an older error', () => {
  const { store, dismissAvailableUpdate, setUi } = createUpdateStore()
  const { setUpdateStatus, dismissUpdate } = store.getState()

  const firstError: UpdateStatus = {
    state: 'error',
    message: 'Network timeout',
    failurePhase: 'download',
    version: '1.6.0'
  }
  const secondError: UpdateStatus = {
    state: 'error',
    message: 'Connection reset',
    failurePhase: 'download',
    version: '1.6.0'
  }
  setUpdateStatus(firstError)
  setUpdateStatus(secondError)
  dismissUpdate(undefined, firstError)

  expect(store.getState().updateStatus).toBe(secondError)
  expect(dismissAvailableUpdate).not.toHaveBeenCalled()
  expect(setUi).not.toHaveBeenCalled()
})

it('clears a closed error to idle and notifies main when it is still the live error', () => {
  const { store, dismissAvailableUpdate, dismissNudge, setUi } = createUpdateStore()
  const { setUpdateStatus, dismissUpdate } = store.getState()

  const closedError: UpdateStatus = {
    state: 'error',
    message: 'Network timeout',
    failurePhase: 'download',
    version: '1.6.0',
    activeNudgeId: 'nudge-1'
  }
  setUpdateStatus(closedError)
  dismissUpdate(undefined, closedError)

  expect(store.getState().updateStatus).toEqual({ state: 'idle' })
  expect(store.getState().dismissedUpdateVersion).toBeNull()
  expect(dismissAvailableUpdate).toHaveBeenCalledTimes(1)
  expect(setUi).not.toHaveBeenCalled()
  expect(dismissNudge).not.toHaveBeenCalled()
})

it('still dismisses a real available offer and scopes it to the closed offer version', () => {
  const { store, dismissAvailableUpdate, dismissNudge, setUi } = createUpdateStore()
  const { setUpdateStatus, dismissUpdate } = store.getState()

  const offer: UpdateStatus = {
    state: 'available',
    version: '1.6.0',
    changelog: null,
    activeNudgeId: 'nudge-2'
  }
  setUpdateStatus(offer)
  setUpdateStatus({
    state: 'downloading',
    percent: 10,
    version: '1.6.0',
    activeNudgeId: 'nudge-2'
  })
  dismissUpdate(undefined, offer)
  expect(store.getState().dismissedUpdateVersion).toBe('1.6.0')
  expect(setUi).toHaveBeenCalledWith({ dismissedUpdateVersion: '1.6.0' })
  expect(dismissAvailableUpdate).toHaveBeenCalledTimes(1)
  expect(dismissNudge).toHaveBeenCalledTimes(1)

  vi.clearAllMocks()
  const olderOffer: UpdateStatus = {
    state: 'available',
    version: '1.6.0',
    changelog: null
  }
  setUpdateStatus({ state: 'available', version: '1.7.0', changelog: null })
  dismissUpdate(undefined, olderOffer)
  expect(store.getState().dismissedUpdateVersion).toBe('1.6.0')
  expect(setUi).toHaveBeenCalledWith({ dismissedUpdateVersion: '1.6.0' })
  expect(dismissNudge).not.toHaveBeenCalled()
})
