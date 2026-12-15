import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { hostCopyCodeText } from '@/lib/host-copy/host-copy-text'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  ConnectCurrentOrcaProfileResult,
  CreateCloudLinkedOrcaProfileResult,
  RefreshCurrentOrcaProfileAuthResult,
  SelectOrcaProfileOrgResult,
  SignOutCurrentOrcaProfileResult
} from '../../../../../shared/orca-profiles/orca-profiles'
import type { AppState } from '../../types'

const ORCA_SIGN_IN_ERROR_TOAST_ID = 'orca-profile-sign-in-error'

export type OrcaProfilesAuthActions = {
  createCloudLinkedOrcaProfile: (args: {
    orgId?: string
    name?: string
  }) => Promise<CreateCloudLinkedOrcaProfileResult | null>
  connectCurrentOrcaProfile: () => Promise<ConnectCurrentOrcaProfileResult | null>
  refreshCurrentOrcaProfileAuth: () => Promise<RefreshCurrentOrcaProfileAuthResult | null>
  signOutCurrentOrcaProfile: (options?: {
    suppressSuccessToast?: boolean
  }) => Promise<SignOutCurrentOrcaProfileResult | null>
  selectOrcaProfileOrg: (orgId: string) => Promise<SelectOrcaProfileOrgResult | null>
}

export const createOrcaProfilesAuthActions: StateCreator<
  AppState,
  [],
  [],
  OrcaProfilesAuthActions
> = (set, get) => {
  let nextConnectAttempt = 0
  let appliedConnectAttempt = 0

  return {
    createCloudLinkedOrcaProfile: async (args) => {
      try {
        const result = await window.api.orcaProfiles.createCloudLinked(args)
        set({
          orcaProfileAuthStatus: result.auth,
          ...(result.status === 'created'
            ? {
                activeOrcaProfileId: result.activeProfileId,
                orcaProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'created') {
          toast.success(
            translate('auto.store.slices.orca.profiles.319d7cf39b', 'Cloud profile created')
          )
        } else if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.orca.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.orca.profiles.f0c9e11a6d',
              'Failed to create cloud profile'
            ),
            { description: result.error }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to create Orca cloud profile:', err)
        toast.error(
          translate('auto.store.slices.orca.profiles.f0c9e11a6d', 'Failed to create cloud profile'),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    },

    connectCurrentOrcaProfile: async () => {
      const attempt = ++nextConnectAttempt
      set({ orcaProfileSignInError: null })
      toast.dismiss?.(ORCA_SIGN_IN_ERROR_TOAST_ID)
      try {
        // Pending PKCE must not block retry; newer linked waits supersede older callbacks.
        const result = await window.api.orcaProfiles.connectCurrent()
        if (attempt < appliedConnectAttempt) {
          return result
        }
        const alreadyConnected = get().orcaProfileAuthStatus?.state === 'connected'
        set({
          orcaProfileAuthStatus: result.auth,
          ...(result.status === 'connected'
            ? {
                activeOrcaProfileId: result.activeProfileId,
                orcaProfiles: result.profiles,
                orcaProfileSignInError: null
              }
            : {})
        })
        if (result.status === 'connected') {
          appliedConnectAttempt = attempt
          toast.dismiss?.(ORCA_SIGN_IN_ERROR_TOAST_ID)
          if (!alreadyConnected) {
            toast.success(
              translate('auto.store.slices.orca.profiles.9fcb07a796', 'Profile connected')
            )
          }
        } else if (result.status === 'unconfigured') {
          set({ orcaProfileSignInError: result.auth.setupMessage ?? null })
          toast.error(
            translate(
              'auto.store.slices.orca.profiles.8b8fa73174',
              'Orca Cloud sign-in is not configured'
            ),
            {
              id: ORCA_SIGN_IN_ERROR_TOAST_ID,
              description: result.auth.setupMessage,
              duration: Infinity
            }
          )
        } else if (result.status === 'timed-out' && !alreadyConnected) {
          const message = translate(
            'auto.store.slices.orca.profiles.signInTimedOut',
            'Sign-in timed out'
          )
          set({ orcaProfileSignInError: message })
          toast.error(message, {
            id: ORCA_SIGN_IN_ERROR_TOAST_ID,
            duration: Infinity
          })
        } else if (
          result.status === 'failed' &&
          (alreadyConnected || result.auth.state !== 'connected')
        ) {
          const description =
            hostCopyCodeText(result.errorCode, translate, result.errorParams) ?? result.error
          set({ orcaProfileSignInError: description })
          // Browser callbacks often finish while Orca is backgrounded, so keep the failure visible until dismissed or retried.
          toast.error(
            translate('auto.store.slices.orca.profiles.33290e88ed', 'Failed to connect profile'),
            {
              id: ORCA_SIGN_IN_ERROR_TOAST_ID,
              description,
              duration: Infinity
            }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to connect Orca profile:', err)
        if (
          attempt >= appliedConnectAttempt &&
          get().orcaProfileAuthStatus?.state !== 'connected'
        ) {
          const description = readIpcErrorDetail(err) ?? String(err)
          set({ orcaProfileSignInError: description })
          toast.error(
            translate('auto.store.slices.orca.profiles.33290e88ed', 'Failed to connect profile'),
            {
              id: ORCA_SIGN_IN_ERROR_TOAST_ID,
              description,
              duration: Infinity
            }
          )
        }
        return null
      }
    },

    refreshCurrentOrcaProfileAuth: async () => {
      try {
        const result = await window.api.orcaProfiles.refreshAuth()
        set({
          orcaProfileAuthStatus: result.auth,
          ...(result.status === 'refreshed'
            ? {
                activeOrcaProfileId: result.activeProfileId,
                orcaProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.orca.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.orca.profiles.2f6c78a039',
              'Failed to refresh profile auth'
            ),
            { description: result.error }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to refresh Orca profile auth:', err)
        toast.error(
          translate('auto.store.slices.orca.profiles.2f6c78a039', 'Failed to refresh profile auth'),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    },

    signOutCurrentOrcaProfile: async (options) => {
      nextConnectAttempt += 1
      appliedConnectAttempt = nextConnectAttempt
      try {
        const result = await window.api.orcaProfiles.signOutCurrent()
        set({
          activeOrcaProfileId: result.activeProfileId,
          orcaProfiles: result.profiles,
          orcaProfileAuthStatus: result.auth,
          orcaProfileSignInError: null
        })
        toast.dismiss?.(ORCA_SIGN_IN_ERROR_TOAST_ID)
        if (!options?.suppressSuccessToast && result.auth.state !== 'connected') {
          toast.success(
            translate('auto.store.slices.orca.profiles.a37b5e6d37', 'Signed out of Orca')
          )
        }
        return result
      } catch (err) {
        console.error('Failed to sign out of Orca profile:', err)
        toast.error(translate('auto.store.slices.orca.profiles.83600521e7', 'Failed to sign out'), {
          description: readIpcErrorDetail(err) ?? String(err)
        })
        return null
      }
    },

    selectOrcaProfileOrg: async (orgId) => {
      try {
        const result = await window.api.orcaProfiles.selectOrg({ orgId })
        set({
          orcaProfileAuthStatus: result.auth,
          ...(result.status === 'selected'
            ? {
                activeOrcaProfileId: result.activeProfileId,
                orcaProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.orca.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.orca.profiles.76deec8f58',
              'Failed to switch organization'
            ),
            { description: result.error }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to switch Orca profile org:', err)
        toast.error(
          translate('auto.store.slices.orca.profiles.76deec8f58', 'Failed to switch organization'),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    }
  }
}
