import { BrowserWindow } from 'electron'
import {
  ensureActiveOrcaProfile,
  getOrcaProfileListState,
  setActiveOrcaProfile
} from '../../orca-profiles/profile-index-store'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile,
  getProfileUserDataPath
} from '../../orca-profiles/profile-storage-paths'
import { markOrcaProfileOpenedThisRun } from '../../orca-profiles/profiles-opened-this-run'
import { initializeBrowserClientHostId } from '../../browser/client-hosts/lifecycle/browser-client-host-id'
import { initSshHostKeyStoreFile } from '../../ssh/host-keys/ssh-host-key-store'
import { initOrcadHeldFenceTokenFile } from '../../managed-server/activation/orcad-held-fence-tokens'
import { createProfileStateStoreForStartup } from '../../persistence/profile-state/startup/profile-state-startup-authority'
import { flushActiveProfileBeforeRelaunch } from '../../orca-profiles/storage/profile-persistence-deadline'
import { swapStore } from '../../persistence/loading-store/store-swap'
import { applyElectronProxySettings } from '../../network/proxy-settings'
import { setDefaultWslDistroOverride } from '../../git/command-runner/host-routing/wsl-command-resolution'
import { initializeTeamCapabilities } from '../../orca-profiles/cloud-auth/initialize-team-capabilities'
import { ORCA_PROFILE_SWITCHED_CHANNEL } from '../../../shared/orca-profiles/orca-profiles'
import { mainProcessState as state } from '../main-process-state'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import { reportProfileStateSaveDelay } from './profile-state-save-delay'

export type SwapActiveProfileOptions = {
  /** Flush-safe hook only; must not set quitting/shutdown state (the process stays alive). */
  onBeforeSwap?: () => void | Promise<void>
}

// Serializes concurrent swapActiveProfile calls so a second switch cannot start
// while the first is between its index write and its store swap (see review:
// interleaved switches can leave the index and the live store on different profiles).
let swapChain: Promise<void> = Promise.resolve()

/**
 * In-process profile switch: opens the new profile's SQLite database BEFORE
 * committing anything, so a failure leaves the outgoing profile fully intact
 * (no index write, no store swap, no rollback needed). Once the new store is
 * open: commits the index, closes the outgoing store's writer, swaps the proxy,
 * reapplies profile-scoped native settings (WSL distro, proxy, team policy),
 * re-inits profile-scoped singletons, and pushes ORCA_PROFILE_SWITCHED_CHANNEL
 * so the renderer can reload.
 *
 * Known limitations (tracked as follow-up, not fixed here):
 * - The daemon is not restarted; PTY sessions from the outgoing profile keep
 *   running detached until they exit naturally.
 * - Browser session state (cookie/partition/password-vault/extension stores)
 *   stays configured for the outgoing profile; `initializeBrowserSessionsForApp`
 *   only runs once at startup. Browser panes opened after a switch may still
 *   resolve to the outgoing profile's storage.
 */
export async function swapActiveProfile(
  newProfileId: string,
  options: SwapActiveProfileOptions = {}
): Promise<void> {
  return runExclusiveOfProfileSwap(() => doSwap(newProfileId, options))
}

/**
 * Runs after any switch in flight and holds later ones until it settles: for work that must not
 * see the active profile change under it.
 */
export function runExclusiveOfProfileSwap<T>(task: () => Promise<T>): Promise<T> {
  const run = swapChain.then(task)
  // Keep the chain alive even if this attempt fails, so the next queued call still runs.
  swapChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

async function doSwap(newProfileId: string, options: SwapActiveProfileOptions): Promise<void> {
  const currentStore = state.store
  if (!currentStore) {
    throw new Error('[profile-swap] store not initialized')
  }

  const { profiles, activeProfileId } = getOrcaProfileListState()
  // Re-check under the serialization lock: another queued switch may have
  // already landed on this profile while we were waiting our turn.
  if (activeProfileId === newProfileId) {
    return
  }
  if (!profiles.some((p) => p.id === newProfileId)) {
    throw new Error(`[profile-swap] unknown target profile: ${newProfileId}`)
  }

  // 1. Drain all in-flight writes for the outgoing profile (still the active one).
  await flushActiveProfileBeforeRelaunch(currentStore)

  // 2. Pre-swap hook — flush-only; must not set isQuitting or stop cloud services,
  // since unlike relaunch the process keeps running after this.
  try {
    await options.onBeforeSwap?.()
  } catch (error) {
    console.warn(
      '[profile-swap] Pre-swap cleanup failed; continuing:',
      error instanceof Error ? error.name : typeof error
    )
  }

  // 3. Open the NEW profile's store first, by computed path, without touching
  // the index yet. If this throws, nothing has been committed: the index and
  // the live store still belong to the outgoing profile, so there is nothing
  // to roll back.
  const userDataPath = getProfileUserDataPath()
  // From here this process holds state of both: the outgoing one's terminals and browser sessions
  // stay alive, and the incoming one's database is opened below even if the switch then fails.
  markOrcaProfileOpenedThisRun(activeProfileId)
  markOrcaProfileOpenedThisRun(newProfileId)
  const newProfileState = await createProfileStateStoreForStartup({
    userDataPath,
    dataFile: getOrcaProfileDataFile(newProfileId, userDataPath),
    databaseFile: getOrcaProfileStateDatabaseFile(newProfileId, userDataPath),
    profileId: newProfileId,
    runtime: 'desktop',
    initializeHomeWorkspace: !state.isServeMode,
    storageAuthority: state.isServeMode ? 'runtime' : 'desktop',
    onPersistenceFailure: reportProfileStateWriteFailure,
    onPersistenceSaveDelayChanged: reportProfileStateSaveDelay
  })

  // 4. New store opened successfully: commit the index.
  setActiveOrcaProfile(newProfileId, userDataPath)
  const newProfile = ensureActiveOrcaProfile(userDataPath)

  // 5. A write can have been scheduled on the outgoing store while step 3 was
  // awaiting the destination's open (e.g. a renderer action); flush it before
  // closing the writer, or freezeWritesAsync would cancel its timer and drop
  // it (a reviewer-flagged data-loss ordering issue).
  try {
    await flushActiveProfileBeforeRelaunch(currentStore)
  } catch (error) {
    console.warn(
      '[profile-swap] Final pre-freeze flush of the outgoing profile failed; continuing:',
      error instanceof Error ? error.name : typeof error
    )
  }
  // Close the outgoing store's writer before redirecting the proxy — the
  // proxy still delegates to the outgoing store at this point.
  try {
    await currentStore.freezeWritesAsync()
  } catch (error) {
    console.warn(
      '[profile-swap] Failed to close the outgoing profile writer:',
      error instanceof Error ? error.name : typeof error
    )
  }

  // 6. Swap the proxy — all existing IPC handlers now read from the new store.
  swapStore(newProfileState.store)
  state.activeOrcaProfile = newProfile

  // 7. Reapply native settings that startup only applies once: the new
  // profile's WSL distro override and network proxy configuration. Awaited,
  // not fire-and-forget: the renderer reload below must not race ahead of it
  // (a reviewer-flagged ordering bug in an earlier revision).
  const newSettings = newProfileState.store.getSettings()
  setDefaultWslDistroOverride(newSettings.terminalWindowsWslDistro ?? null)
  try {
    await applyElectronProxySettings(newSettings)
  } catch {
    console.warn('[profile-swap] Failed to apply the new profile network proxy settings')
  }

  // 8. Load the new profile's team policy; startup does this before the store
  // is exposed, so do the same here before the renderer reloads.
  await initializeTeamCapabilities(userDataPath, newProfile.profile)

  // 9. Re-init singletons that are pinned to the profile directory / data file.
  initializeBrowserClientHostId(newProfile.profileDirectory)
  initSshHostKeyStoreFile(newProfile.dataFile)
  initOrcadHeldFenceTokenFile(newProfile.dataFile)

  // 10. Tell every window to reload, not just the one that asked for the
  // switch: all windows share the one process-wide store, so a second window
  // left unreloaded would keep showing the outgoing profile indefinitely.
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.webContents.isDestroyed()) {
      window.webContents.send(ORCA_PROFILE_SWITCHED_CHANNEL)
    }
  }
}
