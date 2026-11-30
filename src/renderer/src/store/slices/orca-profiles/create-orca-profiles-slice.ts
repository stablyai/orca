import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  OrcaCloudSignInProgress,
  OrcaProfileAuthStatus,
  OrcaProfileSummary,
  SwitchOrcaProfileResult,
  TransferOrcaProfileProjectArgs,
  TransferOrcaProfileProjectResult
} from '../../../../../shared/orca-profiles/orca-profiles'
import type { AppState } from '../../types'
import {
  createOrcaProfilesAuthActions,
  type OrcaProfilesAuthActions
} from './orca-profiles-auth-actions'

export type OrcaProfilesSlice = OrcaProfilesAuthActions & {
  orcaProfiles: OrcaProfileSummary[]
  activeOrcaProfileId: string | null
  orcaProfileAuthStatus: OrcaProfileAuthStatus | null
  orcaProfileSignInProgress: OrcaCloudSignInProgress | null
  orcaProfilesMultiProfileUi: boolean
  orcaProfilesLoading: boolean
  orcaProfileSwitching: boolean
  /** Profiles this run has had open; deleting one of them needs a restart first. */
  orcaProfilesOpenedThisRun: string[]
  fetchOrcaProfiles: () => Promise<void>
  fetchOrcaProfileAuthStatus: () => Promise<OrcaProfileAuthStatus | null>
  createLocalOrcaProfile: (name?: string) => Promise<OrcaProfileSummary | null>
  renameOrcaProfile: (profileId: string, name: string) => Promise<boolean>
  deleteOrcaProfile: (profileId: string) => Promise<boolean>
  switchOrcaProfile: (profileId: string) => Promise<SwitchOrcaProfileResult | null>
  transferOrcaProfileProject: (
    args: TransferOrcaProfileProjectArgs
  ) => Promise<TransferOrcaProfileProjectResult | null>
}

export const createOrcaProfilesSlice: StateCreator<AppState, [], [], OrcaProfilesSlice> = (
  set,
  get,
  api
) => ({
  orcaProfiles: [],
  activeOrcaProfileId: null,
  orcaProfileAuthStatus: null,
  orcaProfileSignInProgress: null,
  orcaProfilesMultiProfileUi: false,
  orcaProfilesLoading: false,
  orcaProfileSwitching: false,
  orcaProfilesOpenedThisRun: [],

  fetchOrcaProfiles: async () => {
    set({ orcaProfilesLoading: true })
    try {
      const [state, authStatus] = await Promise.all([
        window.api.orcaProfiles.list(),
        window.api.orcaProfiles.authStatus()
      ])
      set({
        activeOrcaProfileId: state.activeProfileId,
        orcaProfiles: state.profiles,
        orcaProfilesMultiProfileUi: state.multiProfileUi,
        orcaProfilesOpenedThisRun: state.openedThisRunProfileIds,
        orcaProfileAuthStatus: authStatus,
        orcaProfilesLoading: false
      })
    } catch (err) {
      console.error('Failed to fetch Orca profiles:', err)
      set({ orcaProfilesLoading: false })
    }
  },

  fetchOrcaProfileAuthStatus: async () => {
    try {
      const authStatus = await window.api.orcaProfiles.authStatus()
      set({ orcaProfileAuthStatus: authStatus })
      return authStatus
    } catch (err) {
      console.error('Failed to fetch Orca profile auth status:', err)
      return null
    }
  },

  createLocalOrcaProfile: async (name) => {
    try {
      const state = await window.api.orcaProfiles.createLocal({ name })
      set({
        activeOrcaProfileId: state.activeProfileId,
        orcaProfiles: state.profiles
      })
      void get().fetchOrcaProfileAuthStatus()
      return state.profile
    } catch (err) {
      console.error('Failed to create Orca profile:', err)
      toast.error(
        translate('auto.store.slices.orca.profiles.612f7f6861', 'Failed to create profile'),
        {
          description: err instanceof Error ? err.message : String(err)
        }
      )
      return null
    }
  },

  renameOrcaProfile: async (profileId, name) => {
    try {
      const state = await window.api.orcaProfiles.renameProfile({ profileId, name })
      set({ activeOrcaProfileId: state.activeProfileId, orcaProfiles: state.profiles })
      return true
    } catch (err) {
      console.error('Failed to rename Orca profile:', err)
      toast.error(translate('orcaProfiles.manage.renameFailed', 'Failed to rename profile'), {
        description: err instanceof Error ? err.message : String(err)
      })
      return false
    }
  },

  deleteOrcaProfile: async (profileId) => {
    try {
      const state = await window.api.orcaProfiles.deleteProfile({ profileId })
      set({ activeOrcaProfileId: state.activeProfileId, orcaProfiles: state.profiles })
      return true
    } catch (err) {
      console.error('Failed to delete Orca profile:', err)
      toast.error(translate('orcaProfiles.manage.deleteFailed', 'Failed to delete profile'), {
        description: err instanceof Error ? err.message : String(err)
      })
      return false
    }
  },

  ...createOrcaProfilesAuthActions(set, get, api),

  switchOrcaProfile: async (profileId) => {
    if (!profileId || profileId === get().activeOrcaProfileId) {
      return { status: 'already-active' }
    }
    set({ orcaProfileSwitching: true })
    try {
      const result = await window.api.orcaProfiles.switchProfile({ profileId })
      if (result?.status !== 'relaunching') {
        // Only actual relaunch locks switcher; stale already-active answers must unlock it.
        set({ orcaProfileSwitching: false })
      }
      return result
    } catch (err) {
      console.error('Failed to switch Orca profile:', err)
      set({ orcaProfileSwitching: false })
      toast.error(
        translate('auto.store.slices.orca.profiles.7d4bc516ee', 'Failed to switch profile'),
        {
          description: err instanceof Error ? err.message : String(err)
        }
      )
      return null
    }
  },

  transferOrcaProfileProject: async (args) => {
    try {
      const result = await window.api.orcaProfiles.transferProject(args)
      if (result.status === 'duplicate-target') {
        toast.error(
          translate(
            'auto.store.slices.orca.profiles.f518e89aa5',
            'Project already exists in that profile'
          )
        )
      }
      if (result.status === 'transferred' && result.willRelaunch) {
        set({ orcaProfileSwitching: true })
      }
      return result
    } catch (err) {
      console.error('Failed to transfer Orca profile project:', err)
      toast.error(
        translate('auto.store.slices.orca.profiles.f03ae7f27b', 'Failed to transfer project'),
        {
          description: err instanceof Error ? err.message : String(err)
        }
      )
      return null
    }
  }
})
