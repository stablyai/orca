import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import {
  beginOrcaAccountAvatarSignOut,
  clearOrcaAccountAvatarSignOut,
  completeOrcaAccountAvatarSignOut,
  orcaAccountAvatarKey,
  type OrcaAccountAvatarSignOut
} from './orca-account-avatar-storage'
import { translate } from '@/i18n/i18n'
import { hostCopyCodeText } from '@/lib/host-copy/host-copy-text'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  ConnectCurrentOrcaProfileResult,
  CreateCloudLinkedOrcaProfileResult,
  RefreshCurrentOrcaProfileAuthResult,
  SelectOrcaProfileOrgResult,
  SignOutCurrentOrcaProfileResult,
  OrcaProfileAuthStatus
} from '../../../../../shared/orca-profiles/orca-profiles'
import type { AppState } from '../../types'
import { SIGN_IN_FAILED_TOAST_ID } from './orca-sign-in-failed-toast-id'

function showSignInFailedToast(description: string): void {
  toast.error(
    translate('auto.store.slices.orca.profiles.33290e88ed', 'Failed to connect profile'),
    {
      id: SIGN_IN_FAILED_TOAST_ID,
      // Why: it lands while the person is still in the browser, so it waits for them.
      duration: Infinity,
      description
    }
  )
}

async function clearAvatarSignOutFence(auth: OrcaProfileAuthStatus): Promise<void> {
  const key = orcaAccountAvatarKey(auth)
  if (!key) {
    return
  }
  try {
    await clearOrcaAccountAvatarSignOut(key)
  } catch (error) {
    console.error('Failed to clear Orca avatar sign-out fence:', error)
  }
}

async function beginAvatarSignOutFence(
  auth: OrcaProfileAuthStatus | null,
  expectedUserId: string | undefined
): Promise<OrcaAccountAvatarSignOut | null> {
  const key =
    !expectedUserId || auth?.cloud?.userId === expectedUserId ? orcaAccountAvatarKey(auth) : null
  if (!key) {
    return null
  }
  try {
    return await beginOrcaAccountAvatarSignOut(key)
  } catch (error) {
    console.error('Failed to fence Orca avatar writes during sign-out:', error)
    return null
  }
}

async function settleAvatarSignOutFence(
  signOut: OrcaAccountAvatarSignOut | null,
  succeeded: boolean
): Promise<void> {
  if (!signOut) {
    return
  }
  try {
    await completeOrcaAccountAvatarSignOut(signOut, succeeded)
  } catch (error) {
    console.error('Failed to settle Orca avatar sign-out fence:', error)
  }
}

export type OrcaProfilesAuthActions = {
  createCloudLinkedOrcaProfile: (args: {
    orgId?: string
    name?: string
  }) => Promise<CreateCloudLinkedOrcaProfileResult | null>
  connectCurrentOrcaProfile: () => Promise<ConnectCurrentOrcaProfileResult | null>
  refreshCurrentOrcaProfileAuth: () => Promise<RefreshCurrentOrcaProfileAuthResult | null>
  signOutCurrentOrcaProfile: (options?: {
    suppressSuccessToast?: boolean
    /** Leaves any other linked account signed in. */
    expectedUserId?: string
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
          // A profile whose local setup failed is still saved, so list it.
          void get().fetchOrcaProfiles()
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
      try {
        // Pending PKCE must not block retry; newer linked waits supersede older callbacks.
        const result = await window.api.orcaProfiles.connectCurrent()
        if (attempt < appliedConnectAttempt) {
          return result
        }
        // Why: a new failure updates the toast in place; dismissing first can swallow it mid-exit.
        // A superseded attempt's late result must not clear a newer attempt's failure.
        if (attempt === nextConnectAttempt && result.status !== 'failed') {
          toast.dismiss(SIGN_IN_FAILED_TOAST_ID)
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
          await clearAvatarSignOutFence(result.auth)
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
        } else if (result.status === 'timed-out' && !alreadyConnected) {
          toast.error(
            translate('auto.store.slices.orca.profiles.signInTimedOut', 'Sign-in timed out')
          )
        } else if (
          result.status === 'failed' &&
          !alreadyConnected &&
          result.auth.state !== 'connected'
        ) {
          showSignInFailedToast(
            hostCopyCodeText(result.errorCode, translate, result.errorParams) ?? result.error
          )
        }
        return result
      } catch (err) {
        console.error('Failed to connect Orca profile:', err)
        if (
          attempt >= appliedConnectAttempt &&
          get().orcaProfileAuthStatus?.state !== 'connected'
        ) {
          showSignInFailedToast(readIpcErrorDetail(err) ?? String(err))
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
      const expectedUserId = options?.expectedUserId
      const signOutAttempt = nextConnectAttempt + 1
      const supersedeOlderConnects = (): void => {
        nextConnectAttempt = Math.max(nextConnectAttempt, signOutAttempt)
        appliedConnectAttempt = Math.max(appliedConnectAttempt, signOutAttempt)
        toast.dismiss(SIGN_IN_FAILED_TOAST_ID)
      }
      if (!expectedUserId) {
        supersedeOlderConnects()
      }
      let avatarSignOut: OrcaAccountAvatarSignOut | null = null
      try {
        avatarSignOut = await beginAvatarSignOutFence(get().orcaProfileAuthStatus, expectedUserId)
        const result = await window.api.orcaProfiles.signOutCurrent(
          expectedUserId ? { expectedUserId } : undefined
        )
        await settleAvatarSignOutFence(avatarSignOut, result.status === 'signed-out')
        // Another account's pending sign-in must still land when its account was left alone.
        if (expectedUserId && result.status === 'signed-out') {
          supersedeOlderConnects()
        }
        set({
          orcaProfileAuthStatus: result.auth,
          ...(result.status === 'signed-out'
            ? {
                activeOrcaProfileId: result.activeProfileId,
                orcaProfiles: result.profiles
              }
            : {})
        })
        if (!options?.suppressSuccessToast && result.auth.state !== 'connected') {
          toast.success(
            translate('auto.store.slices.orca.profiles.a37b5e6d37', 'Signed out of Orca')
          )
        }
        return result
      } catch (err) {
        await settleAvatarSignOutFence(avatarSignOut, false)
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
