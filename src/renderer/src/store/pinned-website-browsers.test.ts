import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { unadmittedBrowserPartition } from '#shared/browser/profiles/browser-profile-scope'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import {
  describeBrowserPageAttachFailure,
  isConfirmedRemovedLocalBrowserProfile,
  isRemovedBrowserProfilePartition
} from '@/components/browser-pane/describe-page/browser-page-load-error'
import { resolveWebsiteProfileOptions } from '@/components/websites/website-profile-options'
import { useAppStore } from './index'
import {
  resolveProfileIdForNewWebsite,
  resolveVerifiedProfileIdForNewWebsite
} from './pinned-website-browsers'
import { createBrowserManagedProfileActions } from './slices/browser/profiles/browser-managed-profile-actions'
import { createBrowserProfileListActions } from './slices/browser/profiles/browser-profile-list-actions'
import type { AppState } from './types'

const defaultProfile: BrowserSessionProfile = {
  id: 'default',
  scope: 'default',
  partition: 'persist:orca-browser',
  label: 'Default',
  source: null
}

const personalProfile: BrowserSessionProfile = {
  id: 'personal-work',
  scope: 'isolated',
  partition: 'persist:orca-browser-session-personal-work',
  label: 'Work',
  source: null
}

const managedRepoProfile: BrowserSessionProfile = {
  id: 'managed-repo-1',
  scope: 'isolated',
  partition: 'persist:orca-browser-session-managed-repo-1',
  label: 'Orca repo',
  source: null,
  owner: { kind: 'repo', id: 'repo-1' }
}

const otherManagedProfile: BrowserSessionProfile = {
  id: 'managed-worktree-2',
  scope: 'isolated',
  partition: 'persist:orca-browser-session-managed-worktree-2',
  label: 'Other worktree',
  source: null,
  owner: { kind: 'worktree', id: 'wt-2' }
}

const completeLocal = { [LOCAL_EXECUTION_HOST_ID]: true as const }

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('resolveProfileIdForNewWebsite', () => {
  it('falls back to Default when the local default profile is a managed repo/workspace profile or has been deleted', () => {
    expect(
      resolveProfileIdForNewWebsite({
        settings: {
          browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: managedRepoProfile.id }
        },
        browserSessionProfilesByHostId: {
          [LOCAL_EXECUTION_HOST_ID]: [defaultProfile, personalProfile, managedRepoProfile]
        },
        browserSessionProfilesCompleteByHostId: completeLocal
      })
    ).toBeNull()

    expect(
      resolveProfileIdForNewWebsite({
        settings: {
          browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: 'deleted-profile-id' }
        },
        browserSessionProfilesByHostId: {
          [LOCAL_EXECUTION_HOST_ID]: [defaultProfile, personalProfile]
        },
        browserSessionProfilesCompleteByHostId: completeLocal
      })
    ).toBeNull()

    expect(
      resolveProfileIdForNewWebsite({
        settings: {
          browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: personalProfile.id }
        },
        browserSessionProfilesByHostId: {
          [LOCAL_EXECUTION_HOST_ID]: [defaultProfile, personalProfile, managedRepoProfile]
        },
        browserSessionProfilesCompleteByHostId: completeLocal
      })
    ).toBe(personalProfile.id)
  })

  it('does not discard a personal default profile while only an adopted managed profile or incomplete listing is cached, but falls back when verification is required', () => {
    const partialState = {
      settings: {
        browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: personalProfile.id }
      },
      browserSessionProfilesByHostId: {
        [LOCAL_EXECUTION_HOST_ID]: [managedRepoProfile]
      },
      browserSessionProfilesCompleteByHostId: {}
    }
    expect(resolveProfileIdForNewWebsite(partialState)).toBe(personalProfile.id)
    expect(resolveProfileIdForNewWebsite(partialState, { requireLoaded: true })).toBeNull()

    const failedStartupReadState = {
      settings: {
        browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: personalProfile.id }
      },
      browserSessionProfilesByHostId: {
        [LOCAL_EXECUTION_HOST_ID]: [defaultProfile]
      },
      browserSessionProfilesCompleteByHostId: {}
    }
    expect(resolveProfileIdForNewWebsite(failedStartupReadState)).toBe(personalProfile.id)
    expect(
      resolveProfileIdForNewWebsite(failedStartupReadState, { requireLoaded: true })
    ).toBeNull()
  })
})

describe('resolveWebsiteProfileOptions', () => {
  it('keeps an active or saved managed profile selectable while hiding unrelated managed profiles', () => {
    const result = resolveWebsiteProfileOptions({
      profiles: [defaultProfile, personalProfile, managedRepoProfile, otherManagedProfile],
      profilesComplete: true,
      draftProfileId: managedRepoProfile.id,
      savedProfileId: managedRepoProfile.id
    })
    expect(result.loaded).toBe(true)
    expect(result.removedProfileId).toBeNull()
    expect(result.visible).toBe(true)
    expect(result.selectableProfiles.map((p) => p.id)).toEqual([
      personalProfile.id,
      managedRepoProfile.id
    ])
  })

  it('marks a missing profile as loading when the list is partial or incomplete, and removed only after a complete read', () => {
    const partialCache = resolveWebsiteProfileOptions({
      profiles: [managedRepoProfile],
      profilesComplete: false,
      draftProfileId: 'deleted-profile-id'
    })
    expect(partialCache.loaded).toBe(false)
    expect(partialCache.loadingProfileId).toBe('deleted-profile-id')
    expect(partialCache.removedProfileId).toBeNull()

    const failedStartupRead = resolveWebsiteProfileOptions({
      profiles: [defaultProfile],
      profilesComplete: false,
      draftProfileId: personalProfile.id
    })
    expect(failedStartupRead.loaded).toBe(false)
    expect(failedStartupRead.loadingProfileId).toBe(personalProfile.id)
    expect(failedStartupRead.removedProfileId).toBeNull()

    const afterCompleteLoad = resolveWebsiteProfileOptions({
      profiles: [defaultProfile, personalProfile],
      profilesComplete: true,
      draftProfileId: 'deleted-profile-id'
    })
    expect(afterCompleteLoad.loaded).toBe(true)
    expect(afterCompleteLoad.loadingProfileId).toBeNull()
    expect(afterCompleteLoad.removedProfileId).toBe('deleted-profile-id')
    expect(afterCompleteLoad.visible).toBe(true)
  })
})

describe('describeBrowserPageAttachFailure and removal confirmation', () => {
  it('only treats partition_unavailable as a removed profile when local profiles are completely loaded and omit it', () => {
    const unadmitted = unadmittedBrowserPartition('deleted-profile-id')
    expect(isRemovedBrowserProfilePartition('deleted-profile-id', unadmitted)).toBe(true)
    expect(
      isRemovedBrowserProfilePartition(
        'deleted-profile-id',
        `persist:orca-browser-v1-${'a'.repeat(64)}`
      )
    ).toBe(false)
    expect(isRemovedBrowserProfilePartition(null, unadmitted)).toBe(false)
    expect(isRemovedBrowserProfilePartition('deleted-profile-id', '')).toBe(false)
    expect(isRemovedBrowserProfilePartition('deleted-profile-id', null)).toBe(false)

    // Startup read failure ([Default], incomplete) or partial cache must not claim removal.
    expect(
      isConfirmedRemovedLocalBrowserProfile({
        reason: 'partition_unavailable',
        sessionProfileId: personalProfile.id,
        partition: unadmittedBrowserPartition(personalProfile.id),
        localProfiles: [defaultProfile],
        localProfilesComplete: false
      })
    ).toBe(false)
    expect(
      isConfirmedRemovedLocalBrowserProfile({
        reason: 'partition_unavailable',
        sessionProfileId: personalProfile.id,
        partition: unadmittedBrowserPartition(personalProfile.id),
        localProfiles: [managedRepoProfile],
        localProfilesComplete: false
      })
    ).toBe(false)
    // Present in complete local list -> not removed.
    expect(
      isConfirmedRemovedLocalBrowserProfile({
        reason: 'partition_unavailable',
        sessionProfileId: personalProfile.id,
        partition: unadmittedBrowserPartition(personalProfile.id),
        localProfiles: [defaultProfile, personalProfile],
        localProfilesComplete: true
      })
    ).toBe(false)
    // Absent from complete local list -> confirmed removed.
    expect(
      isConfirmedRemovedLocalBrowserProfile({
        reason: 'partition_unavailable',
        sessionProfileId: 'deleted-profile-id',
        partition: unadmitted,
        localProfiles: [defaultProfile, personalProfile],
        localProfilesComplete: true
      })
    ).toBe(true)
    // Explicit browser_profile_deleted from main confirms removal regardless of cache completeness.
    expect(
      isConfirmedRemovedLocalBrowserProfile({
        reason: 'profile_deleted',
        sessionProfileId: 'deleted-profile-id',
        partition: personalProfile.partition,
        localProfiles: [defaultProfile],
        localProfilesComplete: false
      })
    ).toBe(true)

    expect(
      describeBrowserPageAttachFailure('profile_deleted', undefined, {
        isPinnedWebsite: true
      })
    ).toContain('Edit website')

    expect(
      describeBrowserPageAttachFailure('partition_unavailable', undefined, {
        isPinnedWebsite: true,
        removedProfile: true
      })
    ).toContain('Edit website')

    expect(
      describeBrowserPageAttachFailure('partition_unavailable', undefined, {
        isPinnedWebsite: false,
        removedProfile: true
      })
    ).toContain('browser toolbar menu')

    expect(
      describeBrowserPageAttachFailure('partition_unavailable', undefined, {
        isPinnedWebsite: false,
        removedProfile: false
      })
    ).toContain('stopped unexpectedly')
  })
})

describe('concurrent local profile listing and managed profile deletion', () => {
  const originalWindow = globalThis.window
  const initialStoreState = useAppStore.getState()

  const installBrowserApi = (browser: Record<string, unknown>): void => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal preload stub exposing only the browser profile methods exercised by these tests.
    globalThis.window = { api: { browser } } as unknown as Window & typeof globalThis
  }

  afterEach(() => {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, 'window')
    } else {
      globalThis.window = originalWindow
    }
    useAppStore.setState(initialStoreState, true)
  })

  it('waits for a superseding local profile fetch before resolving the personal default for a new website', async () => {
    const firstList = createDeferred<{ profiles: BrowserSessionProfile[]; complete: boolean }>()
    const secondList = createDeferred<{ profiles: BrowserSessionProfile[]; complete: boolean }>()
    const listCalls = [firstList.promise, secondList.promise]
    let listCallIndex = 0

    installBrowserApi({
      sessionListProfiles: vi.fn(() => listCalls[listCallIndex++]!),
      sessionGetDefaultProfile: vi.fn(async () => personalProfile.id)
    })

    const actions = createBrowserProfileListActions(
      (partial) => useAppStore.setState(partial),
      () => useAppStore.getState()
    )
    useAppStore.setState({
      settings: {
        ...initialStoreState.settings!,
        browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: personalProfile.id }
      },
      browserSessionProfiles: [],
      browserSessionProfilesByHostId: {},
      browserSessionProfilesCompleteByHostId: {},
      removedRuntimeEnvironmentIds: new Set(),
      fetchBrowserSessionProfiles: actions.fetchBrowserSessionProfiles
    })

    // Start verification fetch A, then supersede it with concurrent fetch B before A returns.
    const resolvingPinProfile = resolveVerifiedProfileIdForNewWebsite()
    const supersedingFetch = useAppStore
      .getState()
      .fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)

    let settled = false
    void resolvingPinProfile.then(() => {
      settled = true
    })

    // Request A returns first while B is still in flight; pin resolution must wait for B.
    firstList.resolve({ profiles: [defaultProfile, personalProfile], complete: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    secondList.resolve({ profiles: [defaultProfile, personalProfile], complete: true })
    await supersedingFetch

    await expect(resolvingPinProfile).resolves.toBe(personalProfile.id)
    expect(
      useAppStore.getState().browserSessionProfilesCompleteByHostId[LOCAL_EXECUTION_HOST_ID]
    ).toBe(true)
  })

  it('does not wipe the saved default profile or mark local profiles complete when main reports an incomplete listing', async () => {
    const updateSettings = vi.fn(async () => {})
    installBrowserApi({
      sessionListProfiles: vi.fn(async () => ({
        profiles: [defaultProfile],
        complete: false
      })),
      sessionGetDefaultProfile: vi.fn(async () => null)
    })

    const actions = createBrowserProfileListActions(
      (partial) => useAppStore.setState(partial),
      () => useAppStore.getState()
    )
    useAppStore.setState({
      settings: {
        ...initialStoreState.settings!,
        browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: personalProfile.id }
      },
      updateSettings,
      browserSessionProfiles: [],
      browserSessionProfilesByHostId: {},
      browserSessionProfilesCompleteByHostId: {},
      removedRuntimeEnvironmentIds: new Set()
    })

    await actions.fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)
    expect(useAppStore.getState().browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID]).toEqual([
      defaultProfile
    ])
    expect(
      useAppStore.getState().browserSessionProfilesCompleteByHostId[LOCAL_EXECUTION_HOST_ID]
    ).toBeUndefined()
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('keeps a managed profile in renderer state when main deletion fails and refreshes from main', async () => {
    const fetchBrowserSessionProfiles = vi.fn(async () => {})
    const sessionDeleteProfile = vi.fn(async () => false)
    installBrowserApi({ sessionDeleteProfile })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AppState subset read by createBrowserManagedProfileActions.
    let state = {
      browserSessionProfiles: [defaultProfile, managedRepoProfile],
      browserSessionProfilesByHostId: {
        [LOCAL_EXECUTION_HOST_ID]: [defaultProfile, managedRepoProfile]
      },
      managedBrowserProfileStatusById: {},
      recentlyClosedBrowserTabsByWorktree: {},
      browserTabsByWorktree: {},
      fetchBrowserSessionProfiles
    } as unknown as AppState

    const managedActions = createBrowserManagedProfileActions(
      (partial) => {
        const patch = typeof partial === 'function' ? partial(state) : partial
        state = { ...state, ...patch }
      },
      () => state
    )

    await managedActions.deleteManagedBrowserSessionProfile(managedRepoProfile.owner!)
    expect(sessionDeleteProfile).toHaveBeenCalledWith({ profileId: managedRepoProfile.id })
    expect(state.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID]).toEqual([
      defaultProfile,
      managedRepoProfile
    ])
    expect(fetchBrowserSessionProfiles).toHaveBeenCalledWith(LOCAL_EXECUTION_HOST_ID)

    // When main confirms deletion, drop immediately without waiting for a separate refresh.
    sessionDeleteProfile.mockResolvedValueOnce(true)
    fetchBrowserSessionProfiles.mockClear()
    await managedActions.deleteManagedBrowserSessionProfile(managedRepoProfile.owner!)
    expect(state.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID]).toEqual([defaultProfile])
    expect(fetchBrowserSessionProfiles).not.toHaveBeenCalled()
  })
})
