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
  getBrowserSettingsRuntimeEnvironmentId,
  getDefaultBrowserProfileEpoch,
  getDefaultBrowserProfileForHost,
  hasSyncedDefaultBrowserProfile,
  isDefaultBrowserProfileUnverified,
  noteBrowserProfileChange,
  profileListByHostUpdate,
  setDefaultBrowserProfileSynced,
  updateDefaultBrowserProfileForHost
} from '../hosts/browser-host-state'
import { persistDefaultBrowserProfileOnHost } from '../hosts/browser-host-actions'
import { createBrowserProfileRename } from './browser-profile-rename'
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
  // Why: a real listing always has Default, so an empty one (a web client's local host) proves nothing.
  return async function landListing(
    hostId: ExecutionHostId,
    profiles: BrowserSessionProfile[],
    hostDefaultProfileId: string | null | undefined,
    epoch: number,
    isLatest: () => boolean
  ): Promise<void> {
    set((s) => profileListByHostUpdate(s, profiles, hostId))
    if (profiles.length === 0 || !get().settings) {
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

export function createBrowserProfileListActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  BrowserSlice,
  | 'fetchBrowserSessionProfiles'
  | 'createBrowserSessionProfile'
  | 'renameBrowserSessionProfile'
  | 'deleteBrowserSessionProfile'
> {
  // Only the latest listing may land, with deletions and renames acknowledged while it was in flight.
  const latestListingByHost = new Map<
    ExecutionHostId,
    { removed: Set<string>; renamed: Map<string, string> }
  >()
  const landListing = createProfileListUpdater(set, get)
  const updateListed = (
    hostId: ExecutionHostId,
    update: (profiles: BrowserSessionProfile[]) => BrowserSessionProfile[]
  ): void =>
    set((s) => profileListByHostUpdate(s, update(getBrowserProfilesForHost(s, hostId)), hostId))
  const dropDeletedProfile = async (hostId: ExecutionHostId, profileId: string): Promise<void> => {
    latestListingByHost.get(hostId)?.removed.add(profileId)
    updateListed(hostId, (profiles) => profiles.filter((profile) => profile.id !== profileId))
    // A pending settings write may still install this profile.
    await updateDefaultBrowserProfileForHost(get, getBrowserProfileHostId(hostId), (current) =>
      current === profileId ? null : current
    )
  }
  return {
    fetchBrowserSessionProfiles: async (requestedHostId, change) => {
      const hostId = requestedHostId ?? getBrowserSettingsHostId(get())
      const profileHostId = getBrowserProfileHostId(hostId)
      if (isRemovedRuntimeHostId(hostId, get().removedRuntimeEnvironmentIds)) {
        return
      }
      const listing = { removed: new Set<string>(), renamed: new Map<string, string>() }
      latestListingByHost.set(hostId, listing)
      const isLatest = (): boolean => latestListingByHost.get(hostId) === listing
      const keep = (profiles: BrowserSessionProfile[]) =>
        profiles
          .filter((profile) => !listing.removed.has(profile.id))
          .map((profile) => {
            const label = listing.renamed.get(profile.id)
            return label === undefined ? profile : { ...profile, label }
          })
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
        if (
          !get().browserSessionProfilesByHostId[hostId]?.some((profile) => profile.id === 'default')
        ) {
          setPending(true)
        }
        try {
          const pairingRevision = captureRuntimeEnvironmentRequestRevision(runtimeEnvironmentId)
          if (deleted) {
            await dropDeletedProfile(hostId, deleted)
            if (!canLand()) {
              return
            }
          }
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
            if (canLand()) {
              await landListing(hostId, profiles, result.defaultProfileId, epoch, canLand)
            }
            return {
              hostId,
              environmentId: runtimeEnvironmentId,
              pairingRevision,
              profiles,
              executorRuntimeId: result.executorRuntimeId
            }
          }
          // Retry once if the list failed or a concurrent settings write kept the old default.
          const shouldRetry = () => canLand() && isDefaultBrowserProfileUnverified(hostId)
          try {
            const result = await read()
            if (!shouldRetry()) {
              return result
            }
            // A failed default refresh does not invalidate the listing we just received.
            return await read().catch(() =>
              canLand() ? { ...result, profiles: keep(result.profiles) } : undefined
            )
          } catch (error) {
            if (!shouldRetry()) {
              throw error
            }
          }
          return await read()
        } catch {
          // A deletion already updated the cache. Other failures mark the profile picker unavailable.
          if (!deleted && canLand()) {
            set((s) => profileListByHostUpdate(s, [], hostId))
          }
        } finally {
          if (isLatest()) {
            latestListingByHost.delete(hostId)
            setPending(false)
          }
        }
        return
      }
      try {
        const defaultProfileEpoch = getDefaultBrowserProfileEpoch(profileHostId)
        const [localProfiles, hostDefaultProfileId] = await Promise.all([
          window.api.browser.sessionListProfiles(),
          window.api.browser.sessionGetDefaultProfile?.()
        ])
        // An SSH host's pages use this computer's profiles in their own jars; badges describe those jars.
        const sshSources =
          parsedHostId?.kind === 'ssh'
            ? await window.api.browser
                .sessionClientRouteImportSources({ sshTargetId: parsedHostId.targetId })
                .catch((): Record<string, BrowserSessionProfileSource> => ({}))
            : null
        const profiles = sshSources
          ? localProfiles.map((profile) => ({ ...profile, source: sshSources[profile.id] ?? null }))
          : localProfiles
        if (isLatest()) {
          await landListing(
            hostId,
            keep(profiles),
            hostDefaultProfileId,
            defaultProfileEpoch,
            isLatest
          )
        }
      } catch {
        /* best-effort — stale profile list is preferable to a crash */
      } finally {
        if (isLatest()) {
          latestListingByHost.delete(hostId)
        }
      }
      return undefined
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

    renameBrowserSessionProfile: createBrowserProfileRename((hostId, renamed) => {
      latestListingByHost.get(hostId)?.renamed.set(renamed.id, renamed.label)
      updateListed(hostId, (profiles) =>
        profiles.map((profile) =>
          profile.id === renamed.id ? { ...profile, label: renamed.label } : profile
        )
      )
    }),

    deleteBrowserSessionProfile: async (profileId) => {
      const hostId = getBrowserSettingsHostId(get())
      const runtimeEnvironmentId = getBrowserSettingsRuntimeEnvironmentId(get())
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
