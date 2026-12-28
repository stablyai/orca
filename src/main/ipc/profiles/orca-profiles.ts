import { ipcMain, nativeImage } from 'electron'
import { ACCOUNT_AVATAR_CHANGED } from '#shared/orca-profiles/account-avatar'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import { OrcaAccountAvatarStore } from '../../orca-profiles/orca-account-avatar'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { Store } from '../../persistence/loading-store/store'
import type {
  OrcaCloudSignInProgress,
  OrcaProfileAuthStatus,
  OrcaProfileListResult
} from '../../../shared/orca-profiles/orca-profiles'
import { getOrcaProfileListState } from '../../orca-profiles/profile-index-store'
import { isMultiProfileUiEnabled } from '../../orca-profiles/profile-ui-scope'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import { onOrcaCloudSessionInvalidated } from '../../orca-profiles/cloud-session/profile-cloud-session-invalidation'
import {
  broadcastOrcaProfileAuthStatusChanged,
  broadcastOrcaProfileSignInProgressChanged,
  broadcastTeamPolicyChanges
} from './orca-profile-auth-status-broadcast'
import {
  getOrcaCloudSignInProgress,
  onOrcaCloudSignInProgressChanged
} from '../../orca-profiles/cloud-auth/profile-cloud-sign-in-progress'
import { isFullTrustUIRendererMainFrame } from '../ui'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { RegisterOrcaProfileHandlersOptions } from './orca-profile-action-handlers'

const ORCA_PROFILE_ACTION_IPC_CHANNELS = [
  'orcaProfiles:createLocal',
  'orcaProfiles:switch',
  'orcaProfiles:transferProject',
  'orcaProfiles:findProjectProfiles',
  'orcaProfiles:connectCurrent',
  'orcaProfiles:cancelSignIn',
  'orcaProfiles:createCloudLinked',
  'orcaProfiles:refreshAuth',
  'orcaProfiles:signOutCurrent',
  'orcaProfiles:selectOrg',
  'orcaProfiles:openCloudConsole'
] as const

const ORCA_PROFILE_ACCOUNT_DELETION_IPC_CHANNELS = [
  'orcaProfiles:accountDeletionPreview',
  'orcaProfiles:accountDeletionStart'
] as const

export function registerOrcaProfileHandlers(
  store: Store,
  orcaAccount: OrcaAccountService,
  options: RegisterOrcaProfileHandlersOptions = {}
): void {
  ipcMain.handle('orcaProfiles:list', (): OrcaProfileListResult => ({
    ...getOrcaProfileListState(),
    multiProfileUi: isMultiProfileUiEnabled()
  }))

  ipcMain.handle('orcaProfiles:authStatus', (): OrcaProfileAuthStatus =>
    orcaAccount.getAuthStatus()
  )

  const avatar = new OrcaAccountAvatarStore(
    () => orcaAccount.avatarWriteSession(),
    getProfileUserDataPath,
    (bytes) => !nativeImage.createFromBuffer(bytes).isEmpty()
  )
  orcaAccount.onSignOutStarted(() => sendToAllFullWindows(ACCOUNT_AVATAR_CHANGED))
  ipcMain.handle('orcaProfiles:readAvatar', (event) =>
    isFullTrustUIRendererMainFrame(event) ? avatar.read() : null
  )
  ipcMain.handle('orcaProfiles:beginAvatar', (event, version: string) =>
    isFullTrustUIRendererMainFrame(event) ? avatar.begin(version) : null
  )
  ipcMain.handle('orcaProfiles:saveAvatar', async (event, id: string, src: string) => {
    if (!isFullTrustUIRendererMainFrame(event)) {
      return false
    }
    const saved = await avatar.save(id, src)
    if (saved) {
      sendToAllFullWindows(ACCOUNT_AVATAR_CHANGED)
    }
    return saved
  })
  ipcMain.handle('orcaProfiles:resetAvatar', async (event, version: string) => {
    if (!isFullTrustUIRendererMainFrame(event)) {
      return false
    }
    const reset = await avatar.reset(version)
    if (reset) {
      sendToAllFullWindows(ACCOUNT_AVATAR_CHANGED)
    }
    return reset
  })

  ipcMain.handle('orcaProfiles:signInProgress', (): OrcaCloudSignInProgress | null =>
    getOrcaCloudSignInProgress()
  )

  // Push background invalidation; re-entering onAuthMutation would loop into the relay coordinator that just failed.
  onOrcaCloudSessionInvalidated(broadcastOrcaProfileAuthStatusChanged)
  broadcastTeamPolicyChanges()
  onOrcaCloudSignInProgressChanged(broadcastOrcaProfileSignInProgressChanged)

  registerLazyIpcHandleGroup(ORCA_PROFILE_ACTION_IPC_CHANNELS, async (ipc) => {
    const { registerOrcaProfileActionHandlers } = await import('./orca-profile-action-handlers')
    registerOrcaProfileActionHandlers(store, orcaAccount, options, ipc)
  })

  registerLazyIpcHandleGroup(ORCA_PROFILE_ACCOUNT_DELETION_IPC_CHANNELS, async (ipc) => {
    const { registerOrcaProfileAccountDeletionHandlers } =
      await import('./orca-profile-account-deletion-handlers')
    registerOrcaProfileAccountDeletionHandlers(orcaAccount, ipc)
  })
}
