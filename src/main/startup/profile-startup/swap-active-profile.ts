import { BrowserWindow } from 'electron'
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
  flushActiveProfileBeforeRelaunch
} from '../../orca-profiles/storage/profile-persistence-deadline'
import type { ProfileStateMaintenance } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { runExclusiveProfileStoreOperation } from './profile-store-exclusion'
import { swapStore } from '../../persistence/loading-store/store-swap'
import { ORCA_PROFILE_SWITCHED_CHANNEL } from '../../../shared/orca-profiles/orca-profiles'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import { reportProfileStateSaveDelay } from './profile-state-save-delay'
import { drainProfileWindows } from './profile-window-drain'
import { applyProfileNativeState } from './profile-native-state'
import { pauseMainProcessConnectorForProfileSwitch } from '../cloud-startup/main-process-connector-startup'

export type SwapActiveProfileOptions = {
  /** Must not set quitting/shutdown state; this process stays alive. */
  onBeforeSwap?: () => void | Promise<void>
}

/** Browser cookies/partitions remain process-scoped; outgoing daemon PTYs remain detached. */
export function swapActiveProfile(
  newProfileId: string,
  options: SwapActiveProfileOptions = {}
): Promise<void> {
  return runExclusiveProfileStoreOperation(() => doSwap(newProfileId, options))
}

async function doSwap(newProfileId: string, options: SwapActiveProfileOptions): Promise<void> {
  const currentStore = state.store
  const outgoing = state.activeOrcaProfile
  if (!currentStore || !outgoing) {
    throw new Error('[profile-swap] store not initialized')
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
  await options.onBeforeSwap?.()
  const destination = await createProfileStateStoreForStartup({
    userDataPath,
    dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
    databaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
    profileId: newProfileId,
    deferProfileBindings: true,
    runtime: 'desktop',
    initializeHomeWorkspace: !state.isServeMode,
    storageAuthority: state.isServeMode ? 'runtime' : 'desktop',
    onPersistenceFailure: reportProfileStateWriteFailure,
    onPersistenceSaveDelayChanged: reportProfileStateSaveDelay
  })
  const incoming: ActiveOrcaProfileState = {
    index: { ...outgoing.index, activeProfileId: newProfileId, profiles },
    profile: target,
    dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
    stateDatabaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
    profileDirectory: destination.store.getProfileStorageDirectory()
  }
  let committed = false
  let nativeChanged = false
  let bindingsChanged = false
  let warning = false
  let maintenance: ProfileStateMaintenance | undefined
  let releaseWindows: ((committed?: boolean) => void) | undefined
  let resumeConnector: (() => void) | undefined
  const reportCompletionFailure = (error: unknown): void => {
    warning = true
    console.warn('[profile-swap] Profile committed; some services need a restart:', error)
  }
  try {
    releaseWindows = await drainProfileWindows()
    resumeConnector = await pauseMainProcessConnectorForProfileSwitch()
    await flushActiveProfileBeforeRelaunch(currentStore)
    nativeChanged = true
    await applyProfileNativeState(incoming, destination.store.getSettings(), userDataPath)
    maintenance = await flushActiveProfileBeforeFileMutation(currentStore)
    // No await separates listener installation, index commit and proxy cutover.
    bindingsChanged = true
    destination.store.activateProfileBindings()
    const active = setActiveOrcaProfile(newProfileId, userDataPath)
    incoming.index.activeProfileId = active.activeProfileId
    incoming.index.profiles = active.profiles
    incoming.profile = active.profiles.find((profile) => profile.id === newProfileId)!
    const closingOutgoing = currentStore.freezeWritesAsync().catch(reportCompletionFailure)
    swapStore(destination.store)
    state.activeOrcaProfile = incoming
    committed = true
    await closingOutgoing
    destination.store.restoreProfilePaneIdentity()
  } catch (error) {
    if (!committed) {
      throw error
    }
    reportCompletionFailure(error)
  } finally {
    if (!committed) {
      if (bindingsChanged) {
        currentStore.activateProfileBindings()
      }
      if (maintenance) {
        await maintenance
          .resume()
          .catch((error: unknown) =>
            console.error('[profile-swap] Failed to resume the outgoing writer:', error)
          )
      }
      if (nativeChanged) {
        await applyProfileNativeState(outgoing, currentStore.getSettings(), userDataPath).catch(
          (error: unknown) =>
            console.error('[profile-swap] Failed to restore outgoing native settings:', error)
        )
      }
      await destination.store
        .freezeWritesAsync()
        .catch((error: unknown) =>
          console.error('[profile-swap] Failed to close the speculative writer:', error)
        )
    }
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
      for (const window of BrowserWindow.getAllWindows()) {
        const contents = window.webContents
        if (!contents.isDestroyed()) {
          try {
            contents.send(ORCA_PROFILE_SWITCHED_CHANNEL, warning)
          } catch (error) {
            console.warn(
              '[profile-swap] Notification failed; reloading the committed profile:',
              error
            )
            try {
              contents.reload()
            } catch (reloadError) {
              console.error('[profile-swap] Committed window reload failed:', reloadError)
            }
          }
        }
      }
    }
  }
}
