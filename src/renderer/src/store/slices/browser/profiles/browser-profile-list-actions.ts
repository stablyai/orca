import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'
import type { BrowserSessionProfile } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type {
  BrowserProfileCreateResult,
  BrowserProfileDeleteResult,
  BrowserProfileListResult
} from '../../../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isRemovedRuntimeHostId } from '../../../host-catalog/removed-runtime-host-rows'
import {
  getBrowserProfileHostId,
  getBrowserProfilesForHost,
  getBrowserSettingsHostId,
  getBrowserSettingsRuntimeEnvironmentId,
  getDefaultBrowserProfileEpoch,
  getDefaultBrowserProfileForHost,
  hasSyncedDefaultBrowserProfile,
  profileListByHostUpdate,
  setDefaultBrowserProfileSynced,
  updateDefaultBrowserProfileForHost
} from '../hosts/browser-host-state'
import { persistDefaultBrowserProfileOnHost } from '../hosts/browser-host-actions'

export function createBrowserProfileListActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<
  BrowserSlice,
  'fetchBrowserSessionProfiles' | 'createBrowserSessionProfile' | 'deleteBrowserSessionProfile'
> {
  // Why: change events can overlap fetches; only the latest listing per host may land, or an older one restores a deleted profile.
  const latestListingByHost = new Map<ExecutionHostId, number>()
  const migratingDefaultProfileHosts = new Set<ExecutionHostId>()
  let listingCount = 0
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
  const landListing = async (
    hostId: ExecutionHostId,
    profiles: BrowserSessionProfile[],
    hostDefaultProfileId: string | null | undefined,
    defaultProfileEpoch: number
  ): Promise<void> => {
    set((s) => profileListByHostUpdate(s, profiles, hostId))
    if (profiles.length === 0 || !get().settings) {
      return
    }
    const profileHostId = getBrowserProfileHostId(hostId)
    const hasProfile = (id: string): boolean => profiles.some((p) => p.id === id)
    if (hostDefaultProfileId === undefined) {
      if (getDefaultBrowserProfileEpoch(profileHostId) === defaultProfileEpoch) {
        setDefaultBrowserProfileSynced(profileHostId, false)
      }
      await forgetDefaultProfileUnless(profileHostId, hasProfile)
      return
    }
    if (getDefaultBrowserProfileEpoch(profileHostId) !== defaultProfileEpoch) {
      return
    }
    const hostDefault =
      hostDefaultProfileId && hostDefaultProfileId !== 'default' && hasProfile(hostDefaultProfileId)
        ? hostDefaultProfileId
        : null
    const saved = getDefaultBrowserProfileForHost(get(), profileHostId)
    const syncSaved = async (next: string | null): Promise<void> => {
      if (saved !== next) {
        await updateDefaultBrowserProfileForHost(get, profileHostId, (cur) =>
          cur === saved ? next : cur
        )
      }
    }
    if (
      hostDefault === null &&
      !hasSyncedDefaultBrowserProfile(profileHostId) &&
      saved &&
      hasProfile(saved)
    ) {
      if (migratingDefaultProfileHosts.has(profileHostId)) {
        return
      }
      migratingDefaultProfileHosts.add(profileHostId)
      try {
        const outcome = await persistDefaultBrowserProfileOnHost(profileHostId, saved)
        if (
          (outcome === 'persisted' || outcome === 'invalid_profile') &&
          !isRemovedRuntimeHostId(hostId, get().removedRuntimeEnvironmentIds)
        ) {
          setDefaultBrowserProfileSynced(profileHostId, true)
          if (
            outcome === 'invalid_profile' &&
            getDefaultBrowserProfileEpoch(profileHostId) === defaultProfileEpoch
          ) {
            await syncSaved(null)
          }
        }
        // Transient failures keep the pick and leave the host unsynced so the next listing retries.
      } finally {
        migratingDefaultProfileHosts.delete(profileHostId)
      }
      return
    }
    setDefaultBrowserProfileSynced(profileHostId, true)
    await syncSaved(hostDefault)
  }
  const dropDeletedProfile = async (hostId: ExecutionHostId, profileId: string): Promise<void> => {
    set((s) =>
      profileListByHostUpdate(
        s,
        getBrowserProfilesForHost(s, hostId).filter((profile) => profile.id !== profileId),
        hostId
      )
    )
    await forgetDefaultProfileUnless(getBrowserProfileHostId(hostId), (id) => id !== profileId)
  }
  return {
    fetchBrowserSessionProfiles: async (requestedHostId) => {
      const hostId = requestedHostId ?? getBrowserSettingsHostId(get())
      const profileHostId = getBrowserProfileHostId(hostId)
      const defaultProfileEpoch = getDefaultBrowserProfileEpoch(profileHostId)
      const listing = ++listingCount
      latestListingByHost.set(hostId, listing)
      const isLatest = (): boolean => latestListingByHost.get(hostId) === listing
      const parsedHostId = parseExecutionHostId(hostId)
      const runtimeEnvironmentId =
        parsedHostId?.kind === 'runtime' ? parsedHostId.environmentId : null
      if (runtimeEnvironmentId) {
        try {
          const pairingRevision = captureRuntimeEnvironmentRequestRevision(runtimeEnvironmentId)
          const result = await callRuntimeRpc<BrowserProfileListResult>(
            { kind: 'environment', environmentId: runtimeEnvironmentId },
            'browser.profileList',
            undefined,
            { timeoutMs: 15_000, expectedEnvironmentPairingRevision: pairingRevision }
          )
          // Server never observes client imports; overlay desktop-tracked import badges onto each environment’s jar.
          const clientImportSources = await window.api.browser
            .sessionClientRouteImportSources?.({ environmentId: runtimeEnvironmentId })
            .catch(() => ({}))
          const profiles = result.profiles.map((profile) =>
            !profile.source && clientImportSources?.[profile.id]
              ? { ...profile, source: clientImportSources[profile.id] }
              : profile
          )
          if (isLatest() && !isRemovedRuntimeHostId(hostId, get().removedRuntimeEnvironmentIds)) {
            await landListing(hostId, profiles, result.defaultProfileId, defaultProfileEpoch)
          }
          return {
            hostId,
            environmentId: runtimeEnvironmentId,
            pairingRevision,
            profiles,
            executorRuntimeId: result.executorRuntimeId
          }
        } catch {
          // A host removed while its listing was out keeps no empty list behind.
          if (isLatest() && !isRemovedRuntimeHostId(hostId, get().removedRuntimeEnvironmentIds)) {
            set((s) => profileListByHostUpdate(s, [], hostId))
          }
        }
        return
      }
      try {
        const [localProfiles, hostDefaultProfileId] = await Promise.all([
          window.api.browser.sessionListProfiles(),
          typeof window.api.browser.sessionGetDefaultProfile === 'function'
            ? window.api.browser.sessionGetDefaultProfile()
            : Promise.resolve(undefined)
        ])
        // An SSH host's pages use this computer's profiles in their own jars; badges describe those jars.
        const sshSources =
          parsedHostId?.kind === 'ssh'
            ? await window.api.browser
                .sessionClientRouteImportSources({ sshTargetId: parsedHostId.targetId })
                .catch(() => ({}))
            : null
        const profiles = sshSources
          ? localProfiles.map((profile) => ({ ...profile, source: sshSources[profile.id] ?? null }))
          : localProfiles
        if (isLatest()) {
          await landListing(hostId, profiles, hostDefaultProfileId, defaultProfileEpoch)
        }
      } catch {
        /* best-effort — stale profile list is preferable to a crash */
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
          const result = await callRuntimeRpc<BrowserProfileCreateResult>(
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

    deleteBrowserSessionProfile: async (profileId) => {
      const hostId = getBrowserSettingsHostId(get())
      const runtimeEnvironmentId = getBrowserSettingsRuntimeEnvironmentId(get())
      if (runtimeEnvironmentId) {
        try {
          const result = await callRuntimeRpc<BrowserProfileDeleteResult>(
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
