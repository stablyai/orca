import {
  ORCA_SIGN_IN_CHANNELS,
  ORCA_ACCOUNT_SESSION_CHANNELS,
  ORCA_ACCOUNT_DELETION_CHANNELS
} from '#shared/backend/backend-orca-profiles-ipc-channels'
import { ACCOUNT_AVATAR_CHANGED } from '#shared/orca-profiles/account-avatar'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import { OrcaAccountAvatarStore } from '../../orca-profiles/orca-account-avatar'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { Store } from '../../persistence/loading-store/store'
import type {
  OrcaCloudSignInProgress,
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
import {
  registerLazyIpcGroup,
  type IpcHandleListener,
  type IpcHandleRegistrar
} from '../lazy-ipc-group'
import type { RegisterOrcaProfileHandlersOptions } from './orca-profile-action-handlers'

const ORCA_PROFILE_ACTION_IPC_CHANNELS = [
  'orcaProfiles:createLocal',
  'orcaProfiles:switch',
  'orcaProfiles:transferProject',
  'orcaProfiles:findProjectProfiles',
  ...ORCA_SIGN_IN_CHANNELS,
  'orcaProfiles:createCloudLinked',
  ...ORCA_ACCOUNT_SESSION_CHANNELS
] as const

type ProfileActions = RegisterOrcaProfileHandlersOptions & {
  store: Store
  canDecodeAvatar: (bytes: Buffer) => boolean
}
type IsTrusted = (event: Parameters<IpcHandleListener>[0]) => boolean

export function registerDesktopOrcaProfileHandlers(
  ipc: IpcHandleRegistrar,
  orcaAccount: OrcaAccountService,
  isTrusted: IsTrusted,
  profiles: ProfileActions
): void {
  ipc.handle('orcaProfiles:list', (): OrcaProfileListResult => ({
    ...getOrcaProfileListState(),
    multiProfileUi: isMultiProfileUiEnabled()
  }))
  registerOrcaProfileHandlers(ipc, orcaAccount, isTrusted, profiles)
}

export function registerOrcaProfileHandlers(
  ipc: IpcHandleRegistrar,
  orcaAccount: OrcaAccountService,
  isTrusted: IsTrusted,
  profiles?: ProfileActions
): () => void {
  ipc.handle('orcaProfiles:authStatus', () => orcaAccount.readAuthStatus())

  const avatar = new OrcaAccountAvatarStore(
    () => orcaAccount.avatarWriteSession(),
    getProfileUserDataPath,
    profiles?.canDecodeAvatar ?? 'checked-by-forwarder'
  )
  ipc.handle('orcaProfiles:readAvatar', (event) => (isTrusted(event) ? avatar.read() : null))
  ipc.handle('orcaProfiles:beginAvatar', (event, version: string) =>
    isTrusted(event) ? avatar.begin(version) : null
  )
  ipc.handle('orcaProfiles:saveAvatar', async (event, id: string, src: string) => {
    if (!isTrusted(event)) {
      return false
    }
    const saved = await avatar.save(id, src)
    if (saved) {
      broadcastToAllWindows(ACCOUNT_AVATAR_CHANGED)
    }
    return saved
  })
  ipc.handle('orcaProfiles:resetAvatar', async (event, version: string) => {
    if (!isTrusted(event)) {
      return false
    }
    const reset = await avatar.reset(version)
    if (reset) {
      broadcastToAllWindows(ACCOUNT_AVATAR_CHANGED)
    }
    return reset
  })

  ipc.handle('orcaProfiles:signInProgress', (): OrcaCloudSignInProgress | null =>
    getOrcaCloudSignInProgress()
  )

  // Push background invalidation; re-entering onAuthMutation would loop into the relay coordinator that just failed.
  const stopInvalidation = onOrcaCloudSessionInvalidated(broadcastOrcaProfileAuthStatusChanged)
  const stopPolicy = broadcastTeamPolicyChanges()
  const stopProgress = onOrcaCloudSignInProgressChanged(broadcastOrcaProfileSignInProgressChanged)

  const channels = profiles
    ? ORCA_PROFILE_ACTION_IPC_CHANNELS
    : ([...ORCA_SIGN_IN_CHANNELS, ...ORCA_ACCOUNT_SESSION_CHANNELS] as const)
  registerLazyIpcGroup(ipc, channels, async (actions) => {
    const { registerOrcaProfileActionHandlers, registerOrcaAccountActions } =
      await import('./orca-profile-action-handlers')
    if (profiles) {
      registerOrcaProfileActionHandlers(profiles.store, orcaAccount, profiles, actions)
    }
    registerOrcaAccountActions(orcaAccount, actions)
  })

  registerLazyIpcGroup(ipc, ORCA_ACCOUNT_DELETION_CHANNELS, async (actions) => {
    const { registerOrcaProfileAccountDeletionHandlers } =
      await import('./orca-profile-account-deletion-handlers')
    registerOrcaProfileAccountDeletionHandlers(orcaAccount, actions, isTrusted)
  })
  return () => {
    stopInvalidation()
    stopPolicy()
    stopProgress()
  }
}
