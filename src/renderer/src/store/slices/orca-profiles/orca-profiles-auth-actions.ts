import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isSignInNoticeVisible } from '@/lib/orca-cloud/sign-in-notice-visibility'
import { showAccountSwitchRefusal } from '@/lib/orca-cloud/account-switch-refusal'
import { ORCA_CLOUD_AUTH_SSO_REQUIRED_ERROR } from '../../../../../shared/orca-profile-reconnect-reason'
import type {
  ConnectCurrentOrcaProfileResult,
  CreateCloudLinkedOrcaProfileResult,
  RefreshCurrentOrcaProfileAuthResult,
  SelectOrcaProfileOrgResult,
  SignOutCurrentOrcaProfileResult
} from '../../../../../shared/orca-profiles/orca-profiles'
import type { AppState } from '../../types'

export type OrcaProfilesAuthActions = {
  createCloudLinkedOrcaProfile: (args: {
    orgId?: string
    name?: string
  }) => Promise<CreateCloudLinkedOrcaProfileResult | null>
  /** `openBrowser: false` starts sign-in without opening the browser. */
  connectCurrentOrcaProfile: (args?: {
    openBrowser?: boolean
  }) => Promise<ConnectCurrentOrcaProfileResult | null>
  /** `silent`: an automatic check the person didn't ask for; failures don't toast. */
  refreshCurrentOrcaProfileAuth: (args?: {
    silent?: boolean
  }) => Promise<RefreshCurrentOrcaProfileAuthResult | null>
  signOutCurrentOrcaProfile: (options?: {
    suppressSuccessToast?: boolean
  }) => Promise<SignOutCurrentOrcaProfileResult | null>
  selectOrcaProfileOrg: (orgId: string | null) => Promise<SelectOrcaProfileOrgResult | null>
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
            description: err instanceof Error ? err.message : String(err)
          }
        )
        return null
      }
    },

    connectCurrentOrcaProfile: async (args) => {
      const attempt = ++nextConnectAttempt
      try {
        // Pending PKCE must not block retry; newer linked waits supersede older callbacks.
        const result = await window.api.orcaProfiles.connectCurrent(args)
        if (attempt < appliedConnectAttempt) {
          return result
        }
        const alreadyConnected = get().orcaProfileAuthStatus?.state === 'connected'
        set({
          orcaProfileAuthStatus: result.auth,
          ...(result.status === 'connected'
            ? {
                activeOrcaProfileId: result.activeProfileId,
                orcaProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'connected') {
          appliedConnectAttempt = attempt
          if (!alreadyConnected) {
            toast.success(
              translate('auto.store.slices.orca.profiles.9fcb07a796', 'Profile connected')
            )
          }
        } else if (result.status === 'unconfigured') {
          toast.error(
            translate(
              'auto.store.slices.orca.profiles.8b8fa73174',
              'Orca Cloud sign-in is not configured'
            ),
            {
              description: result.auth.setupMessage
            }
          )
        } else if (result.status === 'timed-out' && !alreadyConnected && !isSignInNoticeVisible()) {
          // Calm, not an error. Said inline where a sign-in notice is on screen; toast otherwise.
          toast(
            translate(
              'auto.store.slices.orca.profiles.signInDidNotFinish',
              'Sign-in didn’t finish. Try again.'
            )
          )
        } else if (result.status === 'failed' && result.accountSwitchRefused) {
          // Said even while signed in: the person picked another account and stayed on this one.
          showAccountSwitchRefusal(result.error)
        } else if (
          result.status === 'failed' &&
          !alreadyConnected &&
          result.auth.state !== 'connected' &&
          result.error === ORCA_CLOUD_AUTH_SSO_REQUIRED_ERROR
        ) {
          // Not a failure to report as one: say what to do.
          toast.error(
            translate(
              'auto.store.slices.orca.profiles.ssoRequired',
              'Your team requires single sign-on'
            ),
            {
              description: translate(
                'auto.store.slices.orca.profiles.ssoRequiredBody',
                'Sign in again and choose Sign in with SSO.'
              )
            }
          )
        } else if (
          result.status === 'failed' &&
          !alreadyConnected &&
          result.auth.state !== 'connected'
        ) {
          toast.error(
            translate('auto.store.slices.orca.profiles.33290e88ed', 'Failed to connect profile'),
            { description: result.error }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to connect Orca profile:', err)
        if (
          attempt >= appliedConnectAttempt &&
          get().orcaProfileAuthStatus?.state !== 'connected'
        ) {
          toast.error(
            translate('auto.store.slices.orca.profiles.33290e88ed', 'Failed to connect profile'),
            {
              description: err instanceof Error ? err.message : String(err)
            }
          )
        }
        return null
      }
    },

    refreshCurrentOrcaProfileAuth: async ({ silent = false } = {}) => {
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
        if (silent) {
          return result
        }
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
        if (silent) {
          return null
        }
        toast.error(
          translate('auto.store.slices.orca.profiles.2f6c78a039', 'Failed to refresh profile auth'),
          {
            description: err instanceof Error ? err.message : String(err)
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
          orcaProfileAuthStatus: result.auth
        })
        if (!options?.suppressSuccessToast && result.auth.state !== 'connected') {
          toast.success(
            translate('auto.store.slices.orca.profiles.a37b5e6d37', 'Signed out of Orca')
          )
        }
        return result
      } catch (err) {
        console.error('Failed to sign out of Orca profile:', err)
        toast.error(translate('auto.store.slices.orca.profiles.83600521e7', 'Failed to sign out'), {
          description: err instanceof Error ? err.message : String(err)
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
        if (result.status === 'selected' && result.refreshPending) {
          // Not a failure: the new team is selected, and its access refreshes on the next cloud call.
          toast.message(
            translate(
              'orcaProfiles.teamSwitchRefreshPending',
              "Switched team. Couldn't refresh your access yet; retrying."
            )
          )
        }
        // Quiet: each caller says what failed in its own words (teamSwitchFailedCopy), so one
        // failure is one toast.
        return result
      } catch (err) {
        console.error('Failed to switch Orca profile org:', err)
        return null
      }
    }
  }
}
