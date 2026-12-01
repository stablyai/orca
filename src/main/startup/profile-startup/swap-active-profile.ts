import {
  getOrcaProfileListState,
  setActiveOrcaProfile,
  type ActiveOrcaProfileState
} from '../../orca-profiles/profile-index-store'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile,
  getProfileUserDataPath
} from '../../orca-profiles/profile-storage-paths'
import { createProfileStateStoreForStartup } from '../../persistence/profile-state/startup/profile-state-startup-authority'
import {
  flushActiveProfileBeforeFileMutation,
  flushActiveProfileBeforeRelaunch,
  withinProfilePersistenceDeadline
} from '../../orca-profiles/storage/profile-persistence-deadline'
import type { ProfileStateMaintenance } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { runExclusiveProfileStoreOperation } from './profile-store-exclusion'
import { captureProfileStore, swapStore } from '../../persistence/loading-store/store-swap'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import { reportProfileStateSaveDelay } from './profile-state-save-delay'
import { drainProfileWindows } from './profile-window-drain'
import { navigateCommittedProfileWindows } from './profile-window-navigation'
import { prepareProfileNativeState } from './profile-native-state'
import { applyElectronProxySettings } from '../../network/proxy-settings'
import { pauseMainProcessConnectorForProfileSwitch } from '../cloud-startup/main-process-connector-startup'
import { pauseProfileOperations } from '../../persistence/loading-store/profile-operation-admission'

export type SwapActiveProfileOptions = {
  /** Must not set quitting/shutdown state; this process stays alive. */
  onBeforeSwap?: () => void | Promise<void>
}

/** Browser cookies/partitions and hosting identity remain process-scoped; outgoing daemon PTYs stay detached. */
export function swapActiveProfile(
  newProfileId: string,
  options: SwapActiveProfileOptions = {}
): Promise<void> {
  return runExclusiveProfileStoreOperation(() => doSwap(newProfileId, options))
}

async function doSwap(newProfileId: string, options: SwapActiveProfileOptions): Promise<void> {
  const currentStore = state.store && captureProfileStore(state.store)
  const outgoing = state.activeOrcaProfile
  if (!currentStore || !outgoing) {
    throw new Error('[profile-swap] store not initialized')
  }
  if (state.isQuitting) {
    throw new Error('orca_profile_switch_quitting')
  }
  const { profiles, activeProfileId } = getOrcaProfileListState()
  if (activeProfileId === newProfileId) {
    return
  }
  const target = profiles.find((profile) => profile.id === newProfileId)
  if (!target) {
    throw new Error(`[profile-swap] unknown target profile: ${newProfileId}`)
  }
  const userDataPath = getProfileUserDataPath()
  await flushActiveProfileBeforeRelaunch(currentStore)
  await withinProfilePersistenceDeadline(async () => {
    await options.onBeforeSwap?.()
  })
  const destination = await withinProfilePersistenceDeadline((signal) =>
    createProfileStateStoreForStartup({
      userDataPath,
      dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
      databaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
      profileId: newProfileId,
      deferProfileBindings: true,
      runtime: 'desktop',
      initializeHomeWorkspace: !state.isServeMode,
      storageAuthority: state.isServeMode ? 'runtime' : 'desktop',
      onPersistenceFailure: reportProfileStateWriteFailure,
      onPersistenceSaveDelayChanged: reportProfileStateSaveDelay,
      signal
    })
  )
  const incoming: ActiveOrcaProfileState = {
    index: { ...outgoing.index, activeProfileId: newProfileId, profiles },
    profile: target,
    dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
    stateDatabaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
    profileDirectory: destination.store.getProfileStorageDirectory()
  }
  let committed = false
  let warning = false
  let maintenance: ProfileStateMaintenance | undefined
  let releaseWindows: ((committed?: boolean) => void) | undefined
  let resumeConnector: (() => void) | undefined
  let resumeProfileOperations: (() => void) | undefined
  let rollbackFailure: Error | undefined
  let swapFailure: unknown
  const reportCompletionFailure = (error: unknown): void => {
    warning = true
    console.warn('[profile-swap] Profile committed; some services need a restart:', error)
  }
  try {
    const applyNativeState = await withinProfilePersistenceDeadline(() =>
      prepareProfileNativeState(incoming, destination.store.getSettings(), userDataPath)
    )
    releaseWindows = await drainProfileWindows()
    resumeConnector = await pauseMainProcessConnectorForProfileSwitch()
    const operations = pauseProfileOperations()
    resumeProfileOperations = operations.resume
    await withinProfilePersistenceDeadline(() => operations.drained)
    await flushActiveProfileBeforeRelaunch(currentStore)
    maintenance = await flushActiveProfileBeforeFileMutation(currentStore)
    // Autonomous mutators may still finish after maintenance's final capture.
    if (currentStore.hasUnpersistedChanges()) {
      throw new Error('orca_profile_changed_during_cutover')
    }
    if (state.isQuitting) {
      throw new Error('orca_profile_switch_quitting')
    }
    // No await separates the irreversible disk owner and all in-process ownership.
    const active = setActiveOrcaProfile(newProfileId, userDataPath)
    committed = true
    incoming.index.activeProfileId = active.activeProfileId
    incoming.index.profiles = active.profiles
    incoming.profile = active.profiles.find((profile) => profile.id === newProfileId)!
    state.activeOrcaProfile = incoming
    swapStore(destination.store)
    destination.store.restoreProfilePaneIdentity()
    applyNativeState()
  } catch (error) {
    if (!committed) {
      swapFailure = error
    } else {
      reportCompletionFailure(error)
    }
  } finally {
    if (!committed) {
      if (maintenance) {
        const paused = maintenance
        try {
          await withinProfilePersistenceDeadline(() => paused.resume())
        } catch (error) {
          rollbackFailure = new Error('orca_profile_rollback_failed', { cause: error })
          reportProfileStateWriteFailure(rollbackFailure)
        }
      }
      await withinProfilePersistenceDeadline(() =>
        destination.store.abortProfileWritesAsync()
      ).catch((error: unknown) =>
        console.error('[profile-swap] Speculative writer abort failed:', error)
      )
    }
    resumeProfileOperations?.()
    try {
      resumeConnector?.()
    } catch (error) {
      if (committed) {
        reportCompletionFailure(error)
      } else {
        console.error('[profile-swap] Failed to resume the outgoing connector:', error)
      }
    }
    try {
      releaseWindows?.(committed)
    } catch (error) {
      if (committed) {
        reportCompletionFailure(error)
      } else {
        console.error('[profile-swap] Failed to release the outgoing windows:', error)
      }
    }
    if (committed) {
      // Navigation cannot depend on renderer registration, native services, or sidecar cleanup.
      navigateCommittedProfileWindows(warning)
      void withinProfilePersistenceDeadline(() => currentStore.freezeWritesAsync())
        .catch(async (error: unknown) => {
          reportCompletionFailure(error)
          await withinProfilePersistenceDeadline(() => currentStore.abortProfileWritesAsync())
        })
        .catch(reportCompletionFailure)
      void withinProfilePersistenceDeadline(() =>
        applyElectronProxySettings(destination.store.getSettings())
      ).catch(reportCompletionFailure)
    }
  }
  if (!committed) {
    throw rollbackFailure ?? swapFailure
  }
}
