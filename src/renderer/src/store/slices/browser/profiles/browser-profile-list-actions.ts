import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import {
  captureRuntimeEnvironmentMachine,
  captureRuntimeEnvironmentRequestRevision,
  runtimeEnvironmentLifetime
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { BrowserSlice } from '../browser-slice-contract'
import type {
  BrowserSessionProfile,
  BrowserSessionProfileSource
} from '#shared/browser/workspaces/browser-workspace-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isRemovedRuntimeHostId } from '../../../host-catalog/removed-runtime-host-rows'
import {
  bumpDefaultBrowserProfileEpoch,
  getBrowserProfileHostId,
  getBrowserProfilesForHost,
  getBrowserSettingsHostId,
  getDefaultBrowserProfileEpoch,
  getDefaultBrowserProfileForHost,
  hasSyncedDefaultBrowserProfile,
  profileListByHostUpdate,
  setDefaultBrowserProfileSynced,
  updateDefaultBrowserProfileForHost
} from '../hosts/browser-host-state'
import { persistDefaultBrowserProfileOnHost } from '../hosts/browser-host-actions'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createBrowserProfileListActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  BrowserSlice,
  'fetchBrowserSessionProfiles' | 'createBrowserSessionProfile' | 'deleteBrowserSessionProfile'
> {
  // Why: change events can overlap fetches; only the latest listing per host may land, or an older one restores a deleted profile.
  const latestListingByHost = new Map<ExecutionHostId, Set<string>>()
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
  const landListing = async (
    hostId: ExecutionHostId,
    profiles: BrowserSessionProfile[],
    hostDefaultProfileId: string | null | undefined,
    epoch: number
  ): Promise<void> => {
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
        : updateDefaultBrowserProfileForHost(get, pHost, (c) => (c === saved ? next : c))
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
              await syncSaved(null)
            }
          }
        }
      } finally {
        migratingDefaultProfileHosts.delete(pHost)
      }
      return
    }
    setDefaultBrowserProfileSynced(pHost, true)
    await syncSaved(hostDefault)
  }
  const dropDeletedProfile = async (hostId: ExecutionHostId, profileId: string): Promise<void> => {
    // A pending listing may also carry unrelated edits, so exclude only the deleted row.
    for (const [host, deleted] of latestListingByHost) {
      if (getBrowserProfileHostId(host) === hostId) {
        deleted.add(profileId)
      }
    }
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
      const deleted = new Set<string>()
      latestListingByHost.set(hostId, deleted)
      const isLatest = (): boolean => latestListingByHost.get(hostId) === deleted
      const remaining = (rows: BrowserSessionProfile[]) =>
        deleted.size ? rows.filter((row) => !deleted.has(row.id)) : rows
      const parsedHostId = parseExecutionHostId(hostId)
      const runtimeEnvironmentId =
        parsedHostId?.kind === 'runtime' ? parsedHostId.environmentId : null
      if (runtimeEnvironmentId) {
        const pairingId = runtimeEnvironmentPairingId(runtimeEnvironmentId)
        const lifetime = pairingId ? runtimeEnvironmentLifetime(pairingId) : null
        const stillPaired = () =>
          !lifetime?.signal.aborted &&
          !isRemovedRuntimeHostId(hostId, get().removedRuntimeEnvironmentIds)
        try {
          const pairingRevision = captureRuntimeEnvironmentRequestRevision(runtimeEnvironmentId)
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
          if (!stillPaired()) {
            return
          }
          const profiles = remaining(result.profiles).map((profile) =>
            !profile.source && clientImportSources?.[profile.id]
              ? { ...profile, source: clientImportSources[profile.id] }
              : profile
          )
          if (isLatest()) {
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
          if (isLatest() && stillPaired() && !deleted.size) {
            set((s) => profileListByHostUpdate(s, [], hostId))
          }
        } finally {
          if (isLatest()) {
            latestListingByHost.delete(hostId)
          }
        }
        return
      }
      try {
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
          await landListing(hostId, remaining(profiles), hostDefaultProfileId, defaultProfileEpoch)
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

    deleteBrowserSessionProfile: async (profileId, remote) => {
      if (remote) {
        try {
          const { environmentId } = remote.target
          const pairingId = runtimeEnvironmentPairingId(environmentId)
          const machine = pairingId ? captureRuntimeEnvironmentMachine(pairingId) : null
          const result = await callRuntimeRpc(
            remote.target,
            'browser.profileDelete',
            { profileId },
            { timeoutMs: 15_000 }
          )
          // A verified re-pair keeps the same machine and its cached profiles.
          if (result.deleted && (remote.isCurrent() || machine?.isProven())) {
            await dropDeletedProfile(toRuntimeExecutionHostId(environmentId), profileId)
          }
          return result.deleted
        } catch {
          return false
        }
      }
      try {
        const ok = await window.api.browser.sessionDeleteProfile({ profileId })
        if (ok) {
          await dropDeletedProfile(LOCAL_EXECUTION_HOST_ID, profileId)
        }
        return ok
      } catch {
        return false
      }
    }
  }
}
