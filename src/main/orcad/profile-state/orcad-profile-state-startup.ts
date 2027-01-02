import type { BackendCoreHost } from '../../backend/core-runtime'
import { agentHookMasterPatch } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { readAgentHookAdmissionPhase } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import { createProfileStateStoreForStartup } from '../../persistence/profile-state/startup/profile-state-startup-authority'
import type { ProfileStateStoreFactoryResult } from '../../persistence/profile-state/startup/profile-state-store-factory'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import { initializeTeamCapabilities } from '../../orca-profiles/cloud-auth/initialize-team-capabilities'
import { recordSharingAtLaunch } from '../../telemetry/consent'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { initSshHostKeyStoreFile } from '../../ssh/host-keys/ssh-host-key-store'
import { initOrcadHeldFenceTokenFile } from '../../managed-server/activation/orcad-held-fence-tokens'
import { emitOrcadProfileStateAuthoritySelected } from './orcad-profile-state-telemetry'
import { isWslHostOrcadProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { recordOrcadServedProfile } from '../orcad-served-profile'
import { loadOrchestrationDbClassIfPresent } from '../../runtime/orchestration/db/orchestration-db-class'

/** WSL hosts are held to a per-distro memory budget; the idle writer thread costs ~13-15 MB. */
export const WSL_HOST_PROFILE_WRITER_IDLE_STOP_MS = 60_000

/** SSH hosts keep their writer thread running; WSL hosts and desktop retire it when idle. */
export function orcadProfileWriterIdleStopMs(
  isWslHost: () => boolean = isWslHostOrcadProcess
): number | undefined {
  return isWslHost() ? WSL_HOST_PROFILE_WRITER_IDLE_STOP_MS : undefined
}

/** Main's WSL startup steps, for a desktop backend core that loads the store in main's place. */
export type ProfileStateWslStartup = {
  /** Before the saved drive answers: a pending UNC conversion rewrites the profile on disk. */
  beforeDriveAnswers(profileId: string): Promise<void>
  /** After them, before the store: the move fence and the moved chats checked against it. */
  beforeStore(): Promise<void>
  /** Once project drives are classified: interrupted moves are reset or finished, bounded. */
  afterDrives(store: ProfileStateStoreFactoryResult['store']): Promise<void>
}

let desktopCoreWslStartup: ProfileStateWslStartup | undefined

/** Only the desktop backend core sets these, before activation; an orcad core never does. */
export function setDesktopCoreWslStartup(steps: ProfileStateWslStartup | undefined): void {
  desktopCoreWslStartup = steps
}

type OrcadProfileStateStartup = {
  store: ProfileStateStoreFactoryResult['store']
  authority: {
    backend: ProfileStateStoreFactoryResult['backend']
    classification: ProfileStateStoreFactoryResult['classification']
    authority_mode: 'sqlite-established'
    runtime: 'orcad'
    migrated: boolean
  }
}

export async function createOrcadProfileStateStartup(
  userDataPath: string,
  {
    onPersistenceFailure,
    onPersistenceSaveDelayChanged,
    desktopProfile = false
  }: Pick<
    BackendCoreHost,
    'onPersistenceFailure' | 'onPersistenceSaveDelayChanged' | 'desktopProfile'
  > = {}
): Promise<OrcadProfileStateStartup> {
  const wsl = desktopCoreWslStartup
  initOrcaProfilePaths()
  const profile = ensureActiveOrcaProfile(userDataPath)
  await initializeTeamCapabilities(userDataPath, profile.profile)
  await wsl?.beforeDriveAnswers(profile.profile.id)
  // As main does: install the access gate's mapped-drive checks, then seed saved drive answers,
  // before the store loads, so a backend or orcad core gates a WSL-mapped project like main.
  const { loadWslMappedDriveStartup } =
    await import('../../wsl/filesystem/wsl-mapped-drive-startup')
  const classifyProjectDrives = await loadWslMappedDriveStartup(userDataPath)
  if (wsl) {
    await wsl.beforeStore()
  } else {
    // File reads only: without them the store's load sweeps can't prove a repo id unmoved and skip.
    const { loadWslMoveFenceAndMovedChats } =
      await import('../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-startup')
    await loadWslMoveFenceAndMovedChats(userDataPath)
  }
  // Real persistence avoids falsely empty RPCs; headless authority keeps automations owned by this host.
  const result = await createProfileStateStoreForStartup({
    userDataPath,
    dataFile: profile.dataFile,
    databaseFile: profile.stateDatabaseFile,
    profileId: profile.profile.id,
    runtime: 'orcad',
    storageAuthority: 'runtime',
    leaveUsageSharingUnset: !desktopProfile,
    desktopProfile,
    serverProfile: !desktopProfile,
    writerIdleStopMs: desktopProfile ? undefined : orcadProfileWriterIdleStopMs(),
    onPersistenceFailure,
    ...(onPersistenceSaveDelayChanged ? { onPersistenceSaveDelayChanged } : {})
  })
  const authority = {
    backend: result.backend,
    classification: result.classification,
    authority_mode: 'sqlite-established' as const,
    runtime: 'orcad' as const,
    migrated: result.migrated
  }
  try {
    // A paired client can change the desktop's pending sidebar choices while sharing is off.
    if (!desktopProfile && result.store.getSettings().telemetry?.sidebarChoices) {
      recordSharingAtLaunch(result.store)
    }
    const saved = result.store.getSettings()
    // Only a profile no desktop has opened lacks a sharing choice; a desktop's own setup ends its wait.
    if (
      !desktopProfile &&
      saved.telemetry?.optedIn === undefined &&
      readAgentHookAdmissionPhase(saved) === 'waiting'
    ) {
      // Save what `orca agent hooks on` saves. A person's off is 'settled'.
      await result.store
        .updateSettingsAndFlush(agentHookMasterPatch(saved.agentHookAdmission, true))
        .catch((error) => console.warn('[agent-hooks] could not end the setup wait:', error))
    }
    // Before any scan, sweep or restore reads a project's drive: only a known WSL letter is gated.
    await classifyProjectDrives(result.store)
    await wsl?.afterDrives(result.store)
    initSshHostKeyStoreFile(profile.dataFile)
    initOrcadHeldFenceTokenFile(profile.dataFile)
    emitOrcadProfileStateAuthoritySelected(authority)
    recordOrcadServedProfile(profile.profile.id)
    // Restart recovery reads an existing orchestration database synchronously during construction.
    await loadOrchestrationDbClassIfPresent(result.store, userDataPath)
    return { store: result.store, authority }
  } catch (error) {
    try {
      await result.store.freezeWritesAsync()
    } catch (closeError) {
      console.error(
        '[persistence] Failed to close profile persistence after startup failure:',
        closeError
      )
    }
    throw error
  }
}
