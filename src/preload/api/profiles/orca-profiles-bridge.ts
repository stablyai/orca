import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PreloadApi } from '../../api-types'
import {
  ORCA_ACCOUNT_AVATAR_LIFECYCLE_CHANNEL,
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
} from '../../../shared/orca-profiles/orca-profile-channels'
import type { OrcaAccountAvatarLifecycle } from '#shared/orca-profiles/orca-account-avatar-lifecycle'
import type {
  OrcaCloudSignInProgress,
  OrcaProfileListResult,
  SwitchOrcaProfileResult,
  TransferOrcaProfileProjectResult
} from '../../../shared/orca-profiles/orca-profiles'
import { prepareAndInvokeAppRestart } from '../../renderer/restart/renderer-restart-wiring'
import { awaitBeforeUnloadCheckpoint } from '../../renderer/renderer-runtime'

export const orcaProfilesApi = {
  initialManagedDevice: process.argv.includes('--orca-managed-device'),
  list: () => ipcRenderer.invoke('orcaProfiles:list'),
  authStatus: () => ipcRenderer.invoke('orcaProfiles:authStatus'),
  onAuthStatusChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL, listener)
  },
  avatarLifecycle: () => ipcRenderer.invoke('orcaProfiles:avatarLifecycle'),
  canCommitAvatar: (account) => ipcRenderer.invoke('orcaProfiles:canCommitAvatar', account),
  onAvatarLifecycleChanged: (
    callback: (event: OrcaAccountAvatarLifecycle) => void
  ): (() => void) => {
    const listener = (_event: unknown, lifecycle: OrcaAccountAvatarLifecycle): void =>
      callback(lifecycle)
    return subscribeToIpc(ORCA_ACCOUNT_AVATAR_LIFECYCLE_CHANNEL, listener)
  },
  onSignInProgressChanged: (
    callback: (progress: OrcaCloudSignInProgress | null) => void
  ): (() => void) => {
    const listener = (_event: unknown, progress: OrcaCloudSignInProgress | null): void =>
      callback(progress)
    return subscribeToIpc(ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, listener)
  },
  createLocal: (args) => ipcRenderer.invoke('orcaProfiles:createLocal', args),
  createCloudLinked: (args) => ipcRenderer.invoke('orcaProfiles:createCloudLinked', args),
  switchProfile: (args) =>
    prepareAndInvokeAppRestart(
      window,
      (): Promise<SwitchOrcaProfileResult> => ipcRenderer.invoke('orcaProfiles:switch', args),
      awaitBeforeUnloadCheckpoint,
      (result) => result.status !== 'already-active'
    ),
  transferProject: async (args) => {
    const invoke = (): Promise<TransferOrcaProfileProjectResult> =>
      ipcRenderer.invoke('orcaProfiles:transferProject', args)
    if (args.mode !== 'move') {
      return invoke()
    }
    const current: OrcaProfileListResult = await ipcRenderer.invoke('orcaProfiles:list')
    if (args.sourceProfileId !== current.activeProfileId) {
      return invoke()
    }
    return prepareAndInvokeAppRestart(
      window,
      invoke,
      awaitBeforeUnloadCheckpoint,
      (result) => result.status === 'transferred' && result.appExit !== undefined
    )
  },
  findProjectProfiles: (args) => ipcRenderer.invoke('orcaProfiles:findProjectProfiles', args),
  connectCurrent: () => ipcRenderer.invoke('orcaProfiles:connectCurrent'),
  signInProgress: () => ipcRenderer.invoke('orcaProfiles:signInProgress'),
  cancelSignIn: () => ipcRenderer.invoke('orcaProfiles:cancelSignIn'),
  refreshAuth: () => ipcRenderer.invoke('orcaProfiles:refreshAuth'),
  signOutCurrent: (args) => ipcRenderer.invoke('orcaProfiles:signOutCurrent', args),
  selectOrg: (args) => ipcRenderer.invoke('orcaProfiles:selectOrg', args),
  openCloudConsole: (args) => ipcRenderer.invoke('orcaProfiles:openCloudConsole', args),
  accountDeletionPreview: () => ipcRenderer.invoke('orcaProfiles:accountDeletionPreview'),
  accountDeletionStart: (args) => ipcRenderer.invoke('orcaProfiles:accountDeletionStart', args)
} satisfies PreloadApi['orcaProfiles']
