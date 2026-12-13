import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import {
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
} from '../../../shared/orca-profiles/orca-profile-channels'
import type {
  OrcaCloudSignInEnd,
  OrcaCloudSignInProgress,
  OrcaProfileListResult,
  SwitchOrcaProfileResult,
  TransferOrcaProfileProjectResult
} from '../../../shared/orca-profiles/orca-profiles'
import {
  ORCA_BILLING_REFRESH_CHANNEL,
  ORCA_BILLING_RETURN_CHANNEL,
  type OrcaBillingReturn
} from '../../../shared/orca-billing'
import {
  ORCA_CLOUD_SETUP_RETURN_CHANNEL,
  type OrcaCloudSetupReturn
} from '../../../shared/orca-cloud-setup-link'
import { prepareAndInvokeAppRestart } from '../../renderer/restart/renderer-restart-wiring'
import { awaitBeforeUnloadCheckpoint } from '../../renderer/renderer-runtime'

export const orcaProfilesApi = {
  initialManagedDevice: process.argv.includes('--orca-managed-device'),
  list: () => ipcRenderer.invoke('orcaProfiles:list'),
  authStatus: () => ipcRenderer.invoke('orcaProfiles:authStatus'),
  onAuthStatusChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL, listener)
  },
  onSignInProgressChanged: (
    callback: (progress: OrcaCloudSignInProgress | null, end: OrcaCloudSignInEnd | null) => void
  ): (() => void) => {
    const listener = (
      _event: unknown,
      progress: OrcaCloudSignInProgress | null,
      end?: OrcaCloudSignInEnd | null
    ): void => callback(progress, end ?? null)
    ipcRenderer.on(ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, listener)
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
  connectCurrent: (args) => ipcRenderer.invoke('orcaProfiles:connectCurrent', args),
  signInProgress: () => ipcRenderer.invoke('orcaProfiles:signInProgress'),
  cancelSignIn: () => ipcRenderer.invoke('orcaProfiles:cancelSignIn'),
  refreshAuth: () => ipcRenderer.invoke('orcaProfiles:refreshAuth'),
  signOutCurrent: () => ipcRenderer.invoke('orcaProfiles:signOutCurrent'),
  selectOrg: (args) => ipcRenderer.invoke('orcaProfiles:selectOrg', args),
  accountMfa: () => ipcRenderer.invoke('orcaProfiles:accountMfa'),
  teamMfaPolicy: (args) => ipcRenderer.invoke('orcaProfiles:teamMfaPolicy', args),
  orgMembersList: (args) => ipcRenderer.invoke('orcaProfiles:orgMembersList', args),
  openCloudConsole: (args) => ipcRenderer.invoke('orcaProfiles:openCloudConsole', args),
  onBillingReturn: (callback: (event: OrcaBillingReturn) => void): (() => void) => {
    const listener = (_event: unknown, payload: OrcaBillingReturn): void => callback(payload)
    ipcRenderer.on(ORCA_BILLING_RETURN_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_BILLING_RETURN_CHANNEL, listener)
  },
  onBillingRefreshRequested: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(ORCA_BILLING_REFRESH_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_BILLING_REFRESH_CHANNEL, listener)
  },
  onCloudSetupReturn: (callback: (event: OrcaCloudSetupReturn) => void): (() => void) => {
    const listener = (_event: unknown, payload: OrcaCloudSetupReturn): void => callback(payload)
    ipcRenderer.on(ORCA_CLOUD_SETUP_RETURN_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ORCA_CLOUD_SETUP_RETURN_CHANNEL, listener)
  },
  billingStatus: () => ipcRenderer.invoke('orcaProfiles:billingStatus'),
  billingPlans: () => ipcRenderer.invoke('orcaProfiles:billingPlans'),
  billingTeamPlans: (args) => ipcRenderer.invoke('orcaProfiles:billingTeamPlans', args),
  cloudSetupStart: (args) => ipcRenderer.invoke('orcaProfiles:cloudSetupStart', args),
  cloudSetupGet: (args) => ipcRenderer.invoke('orcaProfiles:cloudSetupGet', args),
  cloudSetupLink: (args) => ipcRenderer.invoke('orcaProfiles:cloudSetupLink', args),
  accountDeletionPreview: () => ipcRenderer.invoke('orcaProfiles:accountDeletionPreview'),
  accountDeletionStart: (args) => ipcRenderer.invoke('orcaProfiles:accountDeletionStart', args)
} satisfies PreloadApi['orcaProfiles']
