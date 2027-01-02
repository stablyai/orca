import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { unadmittedBrowserPartition } from '#shared/browser/profiles/browser-profile-scope'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import {
  describeBrowserPageAttachFailure,
  isRemovedBrowserProfilePartition
} from '@/components/browser-pane/describe-page/browser-page-load-error'
import { resolveWebsiteProfileOptions } from '@/components/websites/website-profile-options'
import { resolveProfileIdForNewWebsite } from './pinned-website-browsers'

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

describe('resolveProfileIdForNewWebsite', () => {
  it('falls back to Default when the local default profile is a managed repo/workspace profile or has been deleted', () => {
    expect(
      resolveProfileIdForNewWebsite({
        settings: {
          browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: managedRepoProfile.id }
        },
        browserSessionProfilesByHostId: {
          [LOCAL_EXECUTION_HOST_ID]: [defaultProfile, personalProfile, managedRepoProfile]
        }
      })
    ).toBeNull()

    expect(
      resolveProfileIdForNewWebsite({
        settings: {
          browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: 'deleted-profile-id' }
        },
        browserSessionProfilesByHostId: {
          [LOCAL_EXECUTION_HOST_ID]: [defaultProfile, personalProfile]
        }
      })
    ).toBeNull()

    expect(
      resolveProfileIdForNewWebsite({
        settings: {
          browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: personalProfile.id }
        },
        browserSessionProfilesByHostId: {
          [LOCAL_EXECUTION_HOST_ID]: [defaultProfile, personalProfile, managedRepoProfile]
        }
      })
    ).toBe(personalProfile.id)
  })

  it('does not discard a personal default profile while only an adopted managed profile is cached, but falls back when verification is required', () => {
    const partialState = {
      settings: {
        browserDefaultProfileIdByHostId: { [LOCAL_EXECUTION_HOST_ID]: personalProfile.id }
      },
      browserSessionProfilesByHostId: {
        [LOCAL_EXECUTION_HOST_ID]: [managedRepoProfile]
      }
    }
    expect(resolveProfileIdForNewWebsite(partialState)).toBe(personalProfile.id)
    expect(resolveProfileIdForNewWebsite(partialState, { requireLoaded: true })).toBeNull()
  })
})

describe('resolveWebsiteProfileOptions', () => {
  it('keeps an active or saved managed profile selectable while hiding unrelated managed profiles', () => {
    const result = resolveWebsiteProfileOptions({
      profiles: [defaultProfile, personalProfile, managedRepoProfile, otherManagedProfile],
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

  it('marks a missing profile as loading before the full list loads and removed afterward', () => {
    const beforeLoad = resolveWebsiteProfileOptions({
      profiles: [managedRepoProfile],
      draftProfileId: 'deleted-profile-id'
    })
    expect(beforeLoad.loaded).toBe(false)
    expect(beforeLoad.loadingProfileId).toBe('deleted-profile-id')
    expect(beforeLoad.removedProfileId).toBeNull()

    const afterLoad = resolveWebsiteProfileOptions({
      profiles: [defaultProfile, personalProfile],
      draftProfileId: 'deleted-profile-id'
    })
    expect(afterLoad.loaded).toBe(true)
    expect(afterLoad.loadingProfileId).toBeNull()
    expect(afterLoad.removedProfileId).toBe('deleted-profile-id')
    expect(afterLoad.visible).toBe(true)
  })
})

describe('describeBrowserPageAttachFailure for partition_unavailable', () => {
  it('points pinned websites with removed profiles to Edit website and keeps route partitions generic', () => {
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
