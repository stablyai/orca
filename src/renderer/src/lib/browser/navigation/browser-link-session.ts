import type { BrowserClientHostPlacementPreference } from '#shared/browser/client-hosting/browser-client-host-placement'
import { BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { isDefaultBrowserProfileUnverified } from '@/store/slices/browser/hosts/browser-host-state'
import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { runtimeHostsPagesOnThisDesktop } from '../../workspace/creation/surface-policy/client-creation-action-policy'
import type { AppState } from '@/store/types'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { ORCA_BROWSER_PARTITION } from '../../../../../shared/browser/browser-session-partition'
import { getOrcaProfileBrowserDefaultPartition } from '../../../../../shared/orca-profiles/orca-profiles'
import {
  getRepoBrowserProfileId,
  resolveNewBrowserTabProfile
} from '@/store/slices/browser/profiles/browser-new-tab-profile'

function createPartitionResolver(
  state: AppState,
  hostId: ExecutionHostId
): (profileId: string | null, explicit: string | null | undefined) => string | null {
  const profiles = new Map(
    (state.browserSessionProfilesByHostId[hostId] ?? []).map((profile) => [profile.id, profile])
  )
  const defaultPartition =
    profiles.get('default')?.partition ??
    (hostId === LOCAL_EXECUTION_HOST_ID
      ? ((state.activeOrcaProfileId
          ? getOrcaProfileBrowserDefaultPartition(state.activeOrcaProfileId)
          : null) ?? ORCA_BROWSER_PARTITION)
      : null)
  return (id, explicit) => {
    if (explicit) {
      return explicit
    }
    if (id && !profiles.has(id)) {
      return null
    }
    return (id ? profiles.get(id)?.partition : null) ?? defaultPartition
  }
}

export function resolveBrowserLinkSession(
  state: AppState,
  worktreeId: string,
  hostId: ExecutionHostId,
  placementPreference?: BrowserClientHostPlacementPreference
): { sessionProfileId: string | null; sessionPartition: string | null; unverifiedProfile?: true } {
  const host = parseExecutionHostId(hostId)
  if (
    host?.kind === 'runtime' &&
    getRepoBrowserProfileId(state, worktreeId, hostId) === undefined
  ) {
    const statuses = readAppRuntimeStatuses()
    const caps = runtimeHostStatusEntry(statuses, host.environmentId)?.status?.capabilities
    // A runtime without profile switching always opens desktop-hosted pages in Default.
    if (
      caps &&
      !caps.includes(BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY) &&
      runtimeHostsPagesOnThisDesktop(state, host.environmentId, statuses, placementPreference)
    ) {
      return { sessionProfileId: null, sessionPartition: null }
    }
    if (isDefaultBrowserProfileUnverified(hostId)) {
      return { sessionProfileId: null, sessionPartition: null, unverifiedProfile: true }
    }
  }
  const profile = resolveNewBrowserTabProfile(state, worktreeId, hostId)
  return {
    sessionProfileId: profile.sessionProfileId,
    sessionPartition: createPartitionResolver(state, hostId)(
      profile.sessionProfileId,
      profile.sessionPartition
    )
  }
}

export function createBrowserLinkSessionMatcher(
  state: AppState,
  hostId: ExecutionHostId,
  profileId: string | null,
  explicitPartition: string | null
): (workspace: BrowserWorkspace) => boolean {
  const partitionFor = createPartitionResolver(state, hostId)
  const expectedPartition = partitionFor(profileId, explicitPartition)
  // The verified SSH route derives a partition from this target and profile even before its list loads.
  const sshProfileRoute = parseExecutionHostId(hostId)?.kind === 'ssh' && explicitPartition === null
  const matchesByWorkspace = new Map<string, boolean>()
  return (workspace) => {
    const cached = matchesByWorkspace.get(workspace.id)
    if (cached !== undefined) {
      return cached
    }
    // Absent legacy metadata does not prove the default session.
    const matches =
      workspace.sessionProfileId !== undefined &&
      workspace.sessionProfileId === profileId &&
      ((expectedPartition !== null &&
        partitionFor(workspace.sessionProfileId, workspace.sessionPartition) ===
          expectedPartition) ||
        (sshProfileRoute && !workspace.sessionPartition))
    matchesByWorkspace.set(workspace.id, matches)
    return matches
  }
}
