import type { WebContents } from 'electron'
import {
  ensureActiveOrcaProfile,
  setActiveOrcaProfile
} from '../../orca-profiles/profile-index-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { initializeBrowserClientHostId } from '../../browser/client-hosts/lifecycle/browser-client-host-id'
import { initSshHostKeyStoreFile } from '../../ssh/host-keys/ssh-host-key-store'
import { initOrcadHeldFenceTokenFile } from '../../managed-server/activation/orcad-held-fence-tokens'
import { createProfileStateStoreForStartup } from '../../persistence/profile-state/startup/profile-state-startup-authority'
import { flushActiveProfileBeforeRelaunch } from '../../orca-profiles/storage/profile-persistence-deadline'
import { swapStore } from '../../persistence/loading-store/store-swap'
import { ORCA_PROFILE_SWITCHED_CHANNEL } from '../../../shared/orca-profiles/orca-profiles'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import { reportProfileStateSaveDelay } from './profile-state-save-delay'

export type SwapActiveProfileOptions = {
  onBeforeSwap?: () => void | Promise<void>
}

/**
 * In-process profile switch: flushes the current store, opens the new profile's
 * SQLite database, swaps the proxy, re-inits profile-scoped singletons, and
 * pushes ORCA_PROFILE_SWITCHED_CHANNEL so the renderer can reload.
 *
 * The daemon is not restarted here; terminal PTYs from the previous profile
 * continue running detached until they exit naturally. A follow-up can add
 * graceful daemon handoff.
 */
export async function swapActiveProfile(
  newProfileId: string,
  sender: WebContents,
  options: SwapActiveProfileOptions = {}
): Promise<void> {
  const currentStore = state.store
  if (!currentStore) {
    throw new Error('[profile-swap] store not initialized')
  }

  // 1. Drain all in-flight writes for the outgoing profile.
  await flushActiveProfileBeforeRelaunch(currentStore)

  // 2. Pre-swap hook (same purpose as onBeforeRelaunch in the old path).
  try {
    await options.onBeforeSwap?.()
  } catch (error) {
    console.warn(
      '[profile-swap] Pre-swap cleanup failed; continuing:',
      error instanceof Error ? error.name : typeof error
    )
  }

  // 3. Write new active profile ID to the index on disk.
  setActiveOrcaProfile(newProfileId)

  // 4. Load the new profile's store.
  const newProfile = ensureActiveOrcaProfile()
  const newProfileState = await createProfileStateStoreForStartup({
    userDataPath: getProfileUserDataPath(),
    dataFile: newProfile.dataFile,
    databaseFile: newProfile.stateDatabaseFile,
    profileId: newProfile.profile.id,
    runtime: 'desktop',
    initializeHomeWorkspace: !state.isServeMode,
    storageAuthority: state.isServeMode ? 'runtime' : 'desktop',
    onPersistenceFailure: reportProfileStateWriteFailure,
    onPersistenceSaveDelayChanged: reportProfileStateSaveDelay
  })

  // 5. Swap the proxy — all existing IPC handlers now read from the new store.
  swapStore(newProfileState.store)
  state.activeOrcaProfile = newProfile

  // 6. Re-init singletons that are pinned to the profile directory / data file.
  initializeBrowserClientHostId(newProfile.profileDirectory)
  initSshHostKeyStoreFile(newProfile.dataFile)
  initOrcadHeldFenceTokenFile(newProfile.dataFile)

  // 7. Tell the renderer to reload; it will re-hydrate all slices from the new store.
  if (!sender.isDestroyed()) {
    sender.send(ORCA_PROFILE_SWITCHED_CHANNEL)
  }
}
