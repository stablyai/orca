import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  TopoCloudSignInProgress,
  TopoProfileAuthStatus,
  TopoProfileSummary,
  SwitchTopoProfileResult,
  TransferTopoProfileProjectArgs,
  TransferTopoProfileProjectResult
} from '../../../../../shared/topo-profiles/topo-profiles'
import type { AppState } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import type { TopoProfilesAuthActions } from './topo-profiles-auth-actions'

export type TopoProfilesSlice = TopoProfilesAuthActions & {
  topoProfiles: TopoProfileSummary[]
  activeTopoProfileId: string | null
  topoProfileAuthStatus: TopoProfileAuthStatus | null
  topoProfileAuthStatusError: string | null
  topoProfileAuthStatusLoading: boolean
  topoProfileSignInProgress: TopoCloudSignInProgress | null
  topoProfilesMultiProfileUi: boolean
  topoProfilesLoading: boolean
  topoProfileSwitching: boolean
  fetchTopoProfiles: () => Promise<void>
  fetchTopoProfileAuthStatus: (
    reason?: 'initial' | 'retry' | 'refresh' | 'mount'
  ) => Promise<TopoProfileAuthStatus | null>
  createLocalTopoProfile: (name?: string) => Promise<TopoProfileSummary | null>
  switchTopoProfile: (profileId: string) => Promise<SwitchTopoProfileResult | null>
  transferTopoProfileProject: (
    args: TransferTopoProfileProjectArgs
  ) => Promise<TransferTopoProfileProjectResult | null>
}

function formatAuthStatusError(err: unknown): string {
  return (
    readIpcErrorDetail(err) ??
    translate(
      'auto.store.slices.topo.profiles.authStatusFailed',
      'Could not verify your organization sign-in status.'
    )
  )
}

// Auth actions never reject; a chunk that fails to load settles to their failure result with feedback.
function authActionLoadFailure(error: unknown): null {
  console.error('Failed to load Topo profile auth actions:', error)
  toast.error(
    translate('auto.store.slices.topo.profiles.33290e88ed', 'Failed to connect profile'),
    {
      description: readIpcErrorDetail(error) ?? String(error)
    }
  )
  return null
}

// Main pushes session and team-policy changes as forced reads, so a surface mount just after a good read reuses it.
const MOUNT_READ_FRESH_MS = 60_000

const createAuthStatusReader: StateCreator<
  AppState,
  [],
  [],
  TopoProfilesSlice['fetchTopoProfileAuthStatus']
> = (set, get) => {
  let pending: Promise<TopoProfileAuthStatus | null> | null = null
  let readAt = Number.NEGATIVE_INFINITY

  return (reason = 'refresh') => {
    const { topoProfileAuthStatus, topoProfileAuthStatusError } = get()
    if (reason === 'initial' && (topoProfileAuthStatus || topoProfileAuthStatusError)) {
      return Promise.resolve(topoProfileAuthStatus)
    }
    if (
      reason === 'mount' &&
      topoProfileAuthStatus &&
      !topoProfileAuthStatusError &&
      Date.now() - readAt < MOUNT_READ_FRESH_MS
    ) {
      return Promise.resolve(topoProfileAuthStatus)
    }
    // Gate mounts and retries share a read. An auth-change notification needs a fresh snapshot.
    if (pending && reason !== 'refresh') {
      return pending
    }
    const request = Promise.resolve()
      .then(() => window.api.topoProfiles.authStatus())
      .then((status) => {
        if (pending === request) {
          readAt = Date.now()
          set({ topoProfileAuthStatus: status, topoProfileAuthStatusError: null })
        }
        return status
      })
      .catch((err: unknown) => {
        if (pending === request) {
          console.error('Failed to fetch Topo profile auth status:', err)
          set({ topoProfileAuthStatusError: formatAuthStatusError(err) })
        }
        return null
      })
      .finally(() => {
        if (pending === request) {
          pending = null
          set({ topoProfileAuthStatusLoading: false })
        }
      })
    pending = request
    set({ topoProfileAuthStatusLoading: true })
    return request
  }
}

export const createTopoProfilesSlice: StateCreator<AppState, [], [], TopoProfilesSlice> = (
  set,
  get,
  api
) => ({
  topoProfiles: [],
  activeTopoProfileId: null,
  topoProfileAuthStatus: null,
  topoProfileAuthStatusError: null,
  topoProfileAuthStatusLoading: false,
  topoProfileSignInProgress: null,
  topoProfilesMultiProfileUi: false,
  topoProfilesLoading: false,
  topoProfileSwitching: false,

  fetchTopoProfiles: async () => {
    set({ topoProfilesLoading: true })
    try {
      const [state] = await Promise.all([
        window.api.topoProfiles.list(),
        get().fetchTopoProfileAuthStatus('initial')
      ])
      set({
        activeTopoProfileId: state.activeProfileId,
        topoProfiles: state.profiles,
        topoProfilesMultiProfileUi: state.multiProfileUi
      })
    } catch (err) {
      console.error('Failed to fetch Topo profiles:', err)
    } finally {
      set({ topoProfilesLoading: false })
    }
  },

  fetchTopoProfileAuthStatus: createAuthStatusReader(set, get, api),

  createLocalTopoProfile: async (name) => {
    try {
      const state = await window.api.topoProfiles.createLocal({ name })
      set({
        activeTopoProfileId: state.activeProfileId,
        topoProfiles: state.profiles
      })
      void get().fetchTopoProfileAuthStatus()
      return state.profile
    } catch (err) {
      console.error('Failed to create Topo profile:', err)
      toast.error(
        translate('auto.store.slices.topo.profiles.612f7f6861', 'Failed to create profile'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  },

  // Sign-in, sign-out and org actions run on user request, so their code loads on first call.
  ...deferAsyncActions(
    () =>
      import('./topo-profiles-auth-actions').then((m) =>
        m.createTopoProfilesAuthActions(set, get, api)
      ),
    [
      'createCloudLinkedTopoProfile',
      'connectCurrentTopoProfile',
      'refreshCurrentTopoProfileAuth',
      'signOutCurrentTopoProfile',
      'selectTopoProfileOrg'
    ],
    {
      createCloudLinkedTopoProfile: authActionLoadFailure,
      connectCurrentTopoProfile: authActionLoadFailure,
      refreshCurrentTopoProfileAuth: authActionLoadFailure,
      signOutCurrentTopoProfile: authActionLoadFailure,
      selectTopoProfileOrg: authActionLoadFailure
    }
  ),

  switchTopoProfile: async (profileId) => {
    if (!profileId || profileId === get().activeTopoProfileId) {
      return { status: 'already-active' }
    }
    set({ topoProfileSwitching: true })
    try {
      const result = await window.api.topoProfiles.switchProfile({ profileId })
      if (result?.status !== 'relaunching' && result?.status !== 'relaunch-failed') {
        // Only a committed switch locks the switcher; stale already-active answers must unlock it.
        set({ topoProfileSwitching: false })
      }
      return result
    } catch (err) {
      console.error('Failed to switch Topo profile:', err)
      set({ topoProfileSwitching: false })
      toast.error(
        translate('auto.store.slices.topo.profiles.7d4bc516ee', 'Failed to switch profile'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  },

  transferTopoProfileProject: async (args) => {
    try {
      const result = await window.api.topoProfiles.transferProject(args)
      if (result.status === 'duplicate-target') {
        toast.error(
          translate(
            'auto.store.slices.topo.profiles.f518e89aa5',
            'Project already exists in that profile'
          )
        )
      }
      if (result.status === 'transferred' && result.appExit) {
        set({ topoProfileSwitching: true })
      }
      return result
    } catch (err) {
      console.error('Failed to transfer Topo profile project:', err)
      toast.error(
        translate('auto.store.slices.topo.profiles.f03ae7f27b', 'Failed to transfer project'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  }
})
