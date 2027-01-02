import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { BrowserSlice } from '../browser-slice-contract'
import type {
  BrowserSessionProfile,
  BrowserSessionProfileSource
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isRemovedRuntimeHostId } from '../../../host-catalog/removed-runtime-host-rows'
import {
  bumpDefaultBrowserProfileEpoch,
  deletedBrowserProfileId,
  getBrowserProfileHostId,
  getBrowserProfilesForHost,
  getBrowserSettingsHostId,
  getDefaultBrowserProfileEpoch,
  getDefaultBrowserProfileForHost,
  hasCompleteBrowserProfilesForHost,
  hasSyncedDefaultBrowserProfile,
  isDefaultBrowserProfileUnverified,
  noteBrowserProfileChange,
  profileListByHostUpdate,
  setDefaultBrowserProfileSynced,
  updateDefaultBrowserProfileForHost
} from '../hosts/browser-host-state'
import { persistDefaultBrowserProfileOnHost } from '../hosts/browser-host-actions'
import type { AppStoreGet, AppStoreSet } from '../../../types'

function createProfileListUpdater(set: AppStoreSet, get: AppStoreGet) {
  const migratingDefaultProfileHosts = new Set<ExecutionHostId>()
  const forgetDefaultProfileUnless = async (
    hostId: ExecutionHostId,
    isKept: (profileId: string) => boolean
  ): Promise<void> => {
    const saved = get().settings?.browserDefaultProfileIdByHostId?.[hostId]
    if (saved && !isKept(saved)) {
      await updateDefaultBrowserProfileForHost(get, hostId, (current) =>
        current === saved ? null : current
      )
    }
  }
  // Why: a real listing always has Default, so an empty or incomplete one proves nothing.
  return async function landListing(
    hostId: ExecutionHostId,
    profiles: BrowserSessionProfile[],
    hostDefaultProfileId: string | null | undefined,
    epoch: number,
    isLatest: () => boolean,
    complete: boolean
  ): Promise<void> {
    const isComplete = complete && profiles.some((profile) => profile.id === 'default')
    set((s) => profileListByHostUpdate(s, profiles, hostId, { complete: isComplete }))
    if (!isComplete || profiles.length === 0 || !get().settings) {
      return
    }
    const pHost = getBrowserProfileHostId(hostId)
    const has = (id: string): boolean => profiles.some((p) => p.id === id)
    if (hostDefaultProfileId === undefined) {
      if (getDefaultBrowserProfileEpoch(pHost) === epoch) {
        setDefaultBrowserProfileSynced(pHost, false)
      }
      return forgetDefaultProfileUnless(pHost, has)
    }
    if (getDefaultBrowserProfileEpoch(pHost) !== epoch) {
      return
    }
    const hostDefault =
      hostDefaultProfileId && hostDefaultProfileId !== 'default' && has(hostDefaultProfileId)
        ? hostDefaultProfileId
        : null
    const saved = getDefaultBrowserProfileForHost(get(), pHost)
    const syncSaved = (next: string | null) =>
      saved === next
        ? Promise.resolve()
        : updateDefaultBrowserProfileForHost(get, pHost, (c) =>
            c === saved && isLatest() ? next : c
          )
    if (hostDefault === null && !hasSyncedDefaultBrowserProfile(pHost) && saved && has(saved)) {
      if (migratingDefaultProfileHosts.has(pHost)) {
        return
      }
      migratingDefaultProfileHosts.add(pHost)
      try {
        const res = await persistDefaultBrowserProfileOnHost(pHost, saved, epoch)
        const active = !isRemovedRuntimeHostId(hostId, get().removedRuntimeEnvironmentIds)
        if ((res === 'persisted' || res === 'invalid_profile') && active) {
          setDefaultBrowserProfileSynced(pHost, true)
          if (getDefaultBrowserProfileEpoch(pHost) === epoch) {
            bumpDefaultBrowserProfileEpoch(pHost)
            if (res === 'invalid_profile') {
              await forgetDefaultProfileUnless(pHost, (id) => id !== saved)
            }
          }
        }
      } finally {
        migratingDefaultProfileHosts.delete(pHost)
      }
      return
    }
    await syncSaved(hostDefault)
    if (
      isLatest() &&
      getDefaultBrowserProfileEpoch(pHost) === epoch &&
      getDefaultBrowserProfileForHost(get(), pHost) === hostDefault
    ) {
      setDefaultBrowserProfileSynced(pHost, true)
    }
  }
}

type ProfileListFetchResult = void | {
  hostId: ExecutionHostId
  environmentId: string
  pairingRevision: number | undefined
  profiles: BrowserSessionProfile[]
  executorRuntimeId?: string
}

type ActiveProfileListing = {
  removed: Set<string>
  promise: Promise<ProfileListFetchResult>
  supersededBy?: ActiveProfileListing
}

// Prefer any currently active superseding listing; fall back to the historical successor if it already settled.
function followSupersedingListing(
  latestListingByHost: Map<ExecutionHostId, ActiveProfileListing>,
  hostId: ExecutionHostId,
  entry: ActiveProfileListing
): Promise<ProfileListFetchResult> | null {
  const active = latestListingByHost.get(hostId)
  if (active && active !== entry) {
    return active.promise
  }
  let next = entry.supersededBy
  while (next?.supersededBy) {
    next = next.supersededBy
  }
  return next ? next.promise : null
}

async function readLocalOrSshProfileListing(sshTargetId: string | null): Promise<{
  profiles: BrowserSessionProfile[]
  complete: boolean
  hostDefaultProfileId: string | null | undefined
}> {
  const [rawListing, hostDefaultProfileId] = await Promise.all([
    window.api.browser.sessionListProfiles(),
    window.api.browser.sessionGetDefaultProfile?.()
  ])
  const { profiles: localProfiles, complete } = Array.isArray(rawListing)
    ? {
        profiles: rawListing,
        complete: rawListing.some((profile) => profile.id === 'default')
      }
    : rawListing
  // An SSH host's pages use this computer's profiles in their own jars; badges describe those jars.
  const sshSources = sshTargetId
    ? await window.api.browser
        .sessionClientRouteImportSources({ sshTargetId })
        .catch((): Record<string, BrowserSessionProfileSource> => ({}))
    : null
  const profiles = sshSources
    ? localProfiles.map((profile) => ({
        ...profile,
        source: sshSources[profile.id] ?? null
      }))
    : localProfiles
  return { profiles, complete, hostDefaultProfileId }
}

export function createBrowserProfileListActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  BrowserSlice,
  'fetchBrowserSessionProfiles' | 'createBrowserSessionProfile' | 'deleteBrowserSessionProfile'
> {
  // Only the latest listing may land, minus deletions acknowledged while it was in flight.
  const latestListingByHost = new Map<ExecutionHostId, ActiveProfileListing>()
  const landListing = createProfileListUpdater(set, get)
  const dropDeletedProfile = async (hostId: ExecutionHostId, profileId: string): Promise<void> => {
    latestListingByHost.get(hostId)?.removed.add(profileId)
    set((s) =>
      profileListByHostUpdate(
        s,
        getBrowserProfilesForHost(s, hostId).filter((profile) => profile.id !== profileId),
        hostId
      )
    )
    // A pending settings write may still install this profile.
    await updateDefaultBrowserProfileForHost(get, getBrowserProfileHostId(hostId), (current) =>
      current === profileId ? null : current
    )
  }
  return {
    fetchBrowserSessionProfiles: (requestedHostId, change) => {
      const hostId = requestedHostId ?? getBrowserSettingsHostId(get())
      const profileHostId = getBrowserProfileHostId(hostId)
      if (isRemovedRuntimeHostId(hostId, get().removedRuntimeEnvironmentIds)) {
        return Promise.resolve(undefined)
      }
      const removed = new Set<string>()
      const entry: ActiveProfileListing = { removed, promise: Promise.resolve(undefined) }
      const previous = latestListingByHost.get(hostId)
      if (previous) {
        previous.supersededBy = entry
      }
      latestListingByHost.set(hostId, entry)
      const isLatest = (): boolean => latestListingByHost.get(hostId) === entry
      const keep = (profiles: BrowserSessionProfile[]) =>
        removed.size ? profiles.filter((profile) => !removed.has(profile.id)) : profiles
      const followSuperseding = (): Promise<ProfileListFetchResult> | null =>
        followSupersedingListing(latestListingByHost, hostId, entry)
      const run = async (): Promise<ProfileListFetchResult> => {
        const parsedHostId = parseExecutionHostId(hostId)
        const runtimeEnvironmentId =
          parsedHostId?.kind === 'runtime' ? parsedHostId.environmentId : null
        if (runtimeEnvironmentId) {
          const canLand = () =>
            isLatest() && !isRemovedRuntimeHostId(hostId, get().removedRuntimeEnvironmentIds)
          const deleted = deletedBrowserProfileId(change)
          if (change && !isDefaultBrowserProfileUnverified(hostId)) {
            noteBrowserProfileChange(get(), hostId, change)
          }
          // Creating a profile can populate the cache while the host listing is still pending.
          const setPending = (pending: boolean): void => {
            const current = get().pendingBrowserProfileLists
            if (Boolean(current[hostId]) !== pending) {
              set({
                pendingBrowserProfileLists: replaceRecordEntries<true | undefined>(current, [
                  [hostId, pending ? true : null]
                ])
              })
            }
          }
          if (!hasCompleteBrowserProfilesForHost(get(), hostId)) {
            setPending(true)
          }
          let fetchResult: ProfileListFetchResult = undefined
          try {
            const pairingRevision = captureRuntimeEnvironmentRequestRevision(runtimeEnvironmentId)
            if (deleted) {
              await dropDeletedProfile(hostId, deleted)
            }
            if (!deleted || canLand()) {
              const read = async () => {
                const epoch = getDefaultBrowserProfileEpoch(profileHostId)
                const result = await callRuntimeRpc(
                  { kind: 'environment', environmentId: runtimeEnvironmentId },
                  'browser.profileList',
                  undefined,
                  { timeoutMs: 15_000, expectedEnvironmentPairingRevision: pairingRevision }
                )
                // Server never observes client imports; overlay desktop-tracked import badges onto each environment’s jar.
                const clientImportSources = await window.api.browser
                  .sessionClientRouteImportSources?.({ environmentId: runtimeEnvironmentId })
                  .catch((): Record<string, BrowserSessionProfileSource> => ({}))
                const profiles = keep(result.profiles).map((profile) =>
                  !profile.source && clientImportSources?.[profile.id]
                    ? { ...profile, source: clientImportSources[profile.id] }
                    : profile
                )
                if (!canLand()) {
                  return undefined
                }
                await landListing(
                  hostId,
                  profiles,
                  result.defaultProfileId,
                  epoch,
                  canLand,
                  result.profilesComplete !== false
                )
                return canLand()
                  ? {
                      hostId,
                      environmentId: runtimeEnvironmentId,
                      pairingRevision,
                      profiles,
                      executorRuntimeId: result.executorRuntimeId
                    }
                  : undefined
              }
              // Retry once if the list failed or a concurrent settings write kept the old default.
              const shouldRetry = () => canLand() && isDefaultBrowserProfileUnverified(hostId)
              try {
                const result = await read()
                fetchResult = !shouldRetry()
                  ? result
                  : // A failed default refresh does not invalidate the listing we just received.
                    await read().catch(() =>
                      canLand() && result
                        ? { ...result, profiles: keep(result.profiles) }
                        : undefined
                    )
              } catch (error) {
                if (!shouldRetry()) {
                  throw error
                }
                fetchResult = await read()
              }
            }
          } catch {
            // A deletion already updated the cache. Other failures mark the profile picker unavailable.
            if (!deleted && canLand()) {
              set((s) => profileListByHostUpdate(s, [], hostId, { complete: false }))
            }
          } finally {
            if (!canLand()) {
              fetchResult = undefined
            }
            if (isLatest()) {
              latestListingByHost.delete(hostId)
              setPending(false)
            }
          }
          const superseding = followSuperseding()
          return superseding ? await superseding : fetchResult
        }
        try {
          const defaultProfileEpoch = getDefaultBrowserProfileEpoch(profileHostId)
          const { profiles, complete, hostDefaultProfileId } = await readLocalOrSshProfileListing(
            parsedHostId?.kind === 'ssh' ? parsedHostId.targetId : null
          )
          if (isLatest()) {
            await landListing(
              hostId,
              keep(profiles),
              hostDefaultProfileId,
              defaultProfileEpoch,
              isLatest,
              complete
            )
          }
        } catch {
          /* best-effort — stale profile list is preferable to a crash */
        } finally {
          if (isLatest()) {
            latestListingByHost.delete(hostId)
          }
        }
        const superseding = followSuperseding()
        return superseding ? await superseding : undefined
      }
      entry.promise = run()
      return entry.promise
    },

    createBrowserSessionProfile: async (scope, label, requestedHostId) => {
      const hostId = requestedHostId ?? getBrowserSettingsHostId(get())
      const parsedHostId = parseExecutionHostId(hostId)
      const runtimeEnvironmentId =
        parsedHostId?.kind === 'runtime' ? parsedHostId.environmentId : null
      if (runtimeEnvironmentId) {
        try {
          const result = await callRuntimeRpc(
            { kind: 'environment', environmentId: runtimeEnvironmentId },
            'browser.profileCreate',
            { scope, label },
            { timeoutMs: 15_000 }
          )
          const profile = result.profile
          if (profile) {
            set((s) => ({
              ...profileListByHostUpdate(
                s,
                [...getBrowserProfilesForHost(s, hostId), profile],
                hostId
              )
            }))
          }
          return profile
        } catch {
          return null
        }
      }
      try {
        const profile = await window.api.browser.sessionCreateProfile({
          scope,
          label
        })
        if (profile) {
          set((s) => ({
            ...profileListByHostUpdate(
              s,
              [...getBrowserProfilesForHost(s, hostId), profile],
              hostId
            )
          }))
        }
        return profile
      } catch {
        return null
      }
    },

    deleteBrowserSessionProfile: async (profileId, requestedHostId) => {
      const hostId = requestedHostId ?? getBrowserSettingsHostId(get())
      const parsedHostId = parseExecutionHostId(hostId)
      const runtimeEnvironmentId =
        parsedHostId?.kind === 'runtime' ? parsedHostId.environmentId : null
      if (runtimeEnvironmentId) {
        try {
          const result = await callRuntimeRpc(
            { kind: 'environment', environmentId: runtimeEnvironmentId },
            'browser.profileDelete',
            { profileId },
            { timeoutMs: 15_000 }
          )
          if (result.deleted) {
            await dropDeletedProfile(hostId, profileId)
          }
          return result.deleted
        } catch {
          return false
        }
      }
      try {
        const ok = await window.api.browser.sessionDeleteProfile({ profileId })
        if (ok) {
          await dropDeletedProfile(hostId, profileId)
        }
        return ok
      } catch {
        return false
      }
    }
  }
}
