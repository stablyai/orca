import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { UPDATER_FAILURE_COPY } from '#shared/updater/updater-failure-copy'
import { createUiUpdateActions } from '@/store/slices/ui/ui-slice-update-actions'
import type { AppState } from '@/store/types'
import { buildUpdateCardErrorModel } from './update-card-error-model'
import { isUpdateCardVisible } from './update-card-visibility'

const noop = (): void => {}

function buildModel(
  status: UpdateStatus,
  overrides: { cachedVersion?: string | null; installError?: string | null } = {}
) {
  return buildUpdateCardErrorModel({
    status,
    isLocalBuild: false,
    cachedVersion: overrides.cachedVersion ?? null,
    installError: overrides.installError ?? null,
    compatibilityRelaunching: false,
    compatibilitySetupError: null,
    onChooseLocalBuild: noop,
    onEnableHttp1Compatibility: noop,
    onRetryDownload: noop,
    onRecheck: noop,
    onInstallRetry: noop,
    onQuitToInstall: noop
  })
}

function createUpdateStoreHarness(initial: Partial<AppState> = {}) {
  const dismissAvailableUpdate = vi.fn().mockResolvedValue(undefined)
  const dismissNudge = vi.fn().mockResolvedValue(undefined)
  const uiSet = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('window', {
    api: {
      updater: { dismissAvailableUpdate, dismissNudge },
      ui: { set: uiSet }
    }
  })

  const store = createStore<AppState>()((set, get) => {
    const slice = { ...createUiUpdateActions(set, get), ...initial }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only invokes update actions from createUiUpdateActions against the real partial UI slice.
    return slice as unknown as AppState
  })

  return {
    getState: store.getState,
    dismissAvailableUpdate,
    dismissNudge,
    uiSet
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('update-card error model and dismissal', () => {
  it('omits Retry/Re-check and shows the real message for non-retryable compatibility errors', () => {
    const downgrade: UpdateStatus = {
      state: 'error',
      message: UPDATER_FAILURE_COPY.daemonProtocolDowngrade,
      messageCode: 'daemonProtocolDowngrade',
      retryable: false,
      userInitiated: true
    }

    const model = buildModel(downgrade)
    expect(model).not.toBeNull()
    expect(model?.summary).toBe(UPDATER_FAILURE_COPY.daemonProtocolDowngrade)
    expect(model?.primaryAction).toBeUndefined()
    expect(model?.closeKind).not.toBe('minimize')

    const versionedNonRetryable = buildModel(
      {
        state: 'error',
        message: 'macOS staging timed out.',
        version: '1.6.0',
        retryable: false
      },
      { cachedVersion: '1.6.0' }
    )
    expect(versionedNonRetryable?.summary).toBe('macOS staging timed out.')
    expect(versionedNonRetryable?.primaryAction).toBeUndefined()
    expect(versionedNonRetryable?.closeKind).not.toBe('minimize')

    const retryableCheck = buildModel({
      state: 'error',
      message: 'Network timeout',
      userInitiated: true
    })
    expect(retryableCheck?.primaryAction?.label).toBe('Re-check')
    expect(retryableCheck?.closeKind).not.toBe('minimize')
  })

  it('keeps minimize closeKind only for retained/waiting update states', () => {
    const installOnQuit = buildModel({
      state: 'error',
      message: 'Quit Orca.',
      version: '1.6.0',
      installOnQuit: true
    })
    expect(installOnQuit?.closeKind).toBe('minimize')

    const installBlock = buildModel({
      state: 'error',
      message: 'Another Orca instance is running.',
      version: '1.6.0',
      retryAction: 'install',
      installBlock: { reason: 'running-instances', instances: [{ pid: 99, kind: 'window' }] }
    })
    expect(installBlock?.closeKind).toBe('minimize')

    const downloadedWithInstallError = buildModel(
      { state: 'downloaded', version: '1.6.0' },
      { installError: 'Restart refused' }
    )
    expect(downloadedWithInstallError?.closeKind).toBe('minimize')
  })

  it('clears dismissible errors cleanly to idle without wiping prior dismissedUpdateVersion', () => {
    const downgrade: UpdateStatus = {
      state: 'error',
      message: UPDATER_FAILURE_COPY.daemonProtocolDowngrade,
      messageCode: 'daemonProtocolDowngrade',
      retryable: false,
      userInitiated: true
    }
    const harness = createUpdateStoreHarness({
      updateStatus: downgrade,
      dismissedUpdateVersion: '1.5.0',
      updateUserInitiatedCycle: true,
      updateSettingsRun: 'running'
    })

    expect(
      isUpdateCardVisible({
        status: harness.getState().updateStatus,
        dismissedVersion: harness.getState().dismissedUpdateVersion,
        cachedVersion: null,
        updateUserInitiatedCycle: true,
        collapsed: false
      })
    ).toBe(true)

    harness.getState().dismissUpdate()

    const next = harness.getState()
    expect(next.updateStatus).toEqual({ state: 'idle' })
    expect(next.dismissedUpdateVersion).toBe('1.5.0')
    expect(next.updateCardCollapsed).toBe(false)
    expect(next.updateUserInitiatedCycle).toBe(false)
    expect(next.updateSettingsRun).toBeNull()
    expect(harness.uiSet).not.toHaveBeenCalled()
    expect(harness.dismissAvailableUpdate).toHaveBeenCalledTimes(1)
    expect(
      isUpdateCardVisible({
        status: next.updateStatus,
        dismissedVersion: next.dismissedUpdateVersion,
        cachedVersion: null,
        updateUserInitiatedCycle: next.updateUserInitiatedCycle,
        collapsed: next.updateCardCollapsed
      })
    ).toBe(false)
  })

  it('preserves retained recovery errors and required-by-team errors on dismissUpdate', () => {
    const installOnQuit: UpdateStatus = {
      state: 'error',
      message: 'Quit Orca.',
      version: '1.6.0',
      installOnQuit: true
    }
    const quitHarness = createUpdateStoreHarness({ updateStatus: installOnQuit })
    quitHarness.getState().dismissUpdate('1.6.0')
    expect(quitHarness.getState().updateStatus).toEqual(installOnQuit)
    expect(quitHarness.getState().dismissedUpdateVersion).toBe('1.6.0')
    expect(quitHarness.uiSet).toHaveBeenCalledWith({ dismissedUpdateVersion: '1.6.0' })

    const teamRequired: UpdateStatus = {
      state: 'error',
      message: 'Install failed.',
      version: '1.6.0',
      requiredByTeam: true,
      retryable: false
    }
    const teamHarness = createUpdateStoreHarness({ updateStatus: teamRequired })
    teamHarness.getState().dismissUpdate()
    expect(teamHarness.getState().updateStatus).toEqual(teamRequired)
  })
})
