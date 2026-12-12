import type { AppState } from '@/store/types'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getDefaultBrowserProfileForHost } from '@/store/slices/browser/hosts/browser-host-state'
import {
  managedBrowserProfileLabel,
  planNewBrowserTabProfile,
  resolveNewBrowserTabProfile
} from '@/store/slices/browser/profiles/browser-new-tab-profile'
import {
  isManagedBrowserProfileOf,
  type ManagedBrowserProfileOwner
} from '../../../../../../shared/browser/profiles/browser-profile-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

/** Whose new tabs the import serves, which picks the step's wording. */
export type BrowserUseImportReason = 'new-tabs' | 'repo' | 'workspace' | 'fallback'

/** Flat so a shallow-compared selector can return it. */
export type BrowserUseImportTarget = {
  /** null while the workspace's own profile is not made yet; it is made on Import. */
  profileId: string | null
  /** Raw profile label; Default's is translated at display time. */
  label: string | undefined
  reason: BrowserUseImportReason
  managedOwnerKind: ManagedBrowserProfileOwner['kind'] | null
  managedOwnerId: string | null
  worktreeId: string | null
}

/** The profile the current workspace's new tabs use on this host, else the host's pick for new tabs, else Default. */
export function selectBrowserUseImportTarget(
  state: AppState,
  hostId: ExecutionHostId
): BrowserUseImportTarget {
  const worktreeId = state.activeWorktreeId
  // Why the same host only: another host's workspace browses through another jar than this host's import fills.
  if (worktreeId && getExecutionHostIdForWorktree(state, worktreeId) === hostId) {
    const plan = planNewBrowserTabProfile(state, worktreeId, hostId)
    if (plan.kind === 'managed') {
      // Why the local list: managed profiles live there, while Settings may mirror an SSH host's list.
      const listed = (state.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID] ?? []).find(
        (profile) => isManagedBrowserProfileOf(profile, plan.owner)
      )
      return {
        profileId: listed?.id ?? null,
        label: listed?.label ?? managedBrowserProfileLabel(state, plan.owner, worktreeId),
        reason: plan.owner.kind === 'repo' ? 'repo' : 'workspace',
        managedOwnerKind: plan.owner.kind,
        managedOwnerId: plan.owner.id,
        worktreeId
      }
    }
    return knownProfileTarget(state, plan.profileId, plan.fromRepoPick ? 'repo' : 'new-tabs')
  }
  const scope = state.settings?.browserProfileScope ?? 'shared'
  const scopeApplies = parseExecutionHostId(hostId)?.kind !== 'runtime' && scope !== 'shared'
  return knownProfileTarget(
    state,
    getDefaultBrowserProfileForHost(state, hostId),
    scopeApplies ? 'fallback' : 'new-tabs'
  )
}

function knownProfileTarget(
  state: AppState,
  profileId: string | null,
  reason: BrowserUseImportReason
): BrowserUseImportTarget {
  const id = profileId ?? 'default'
  return {
    profileId: id,
    label: state.browserSessionProfiles.find((profile) => profile.id === id)?.label,
    reason,
    managedOwnerKind: null,
    managedOwnerId: null,
    worktreeId: null
  }
}

/** The import's profile id, making the workspace's own profile through the new-tab path when missing; null if that fails. */
export async function ensureBrowserUseImportProfile(
  getState: () => AppState,
  subscribe: (listener: (state: AppState) => void) => () => void,
  hostId: ExecutionHostId
): Promise<string | null> {
  const state = getState()
  const target = selectBrowserUseImportTarget(state, hostId)
  if (
    target.profileId ||
    !target.worktreeId ||
    !target.managedOwnerKind ||
    !target.managedOwnerId
  ) {
    return target.profileId
  }
  const owner: ManagedBrowserProfileOwner = {
    kind: target.managedOwnerKind,
    id: target.managedOwnerId
  }
  // Why the new-tab path: it shares the owner's pending creation, so a tab and the import never mint two profiles.
  const { sessionProfileId } = resolveNewBrowserTabProfile(state, target.worktreeId, hostId)
  if (!sessionProfileId) {
    return 'default'
  }
  const settled = (next: AppState): string | null | undefined => {
    const made = (next.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID] ?? []).find(
      (profile) => isManagedBrowserProfileOf(profile, owner)
    )
    if (made) {
      return made.id
    }
    return next.managedBrowserProfileStatusById[sessionProfileId] === 'failed' ? null : undefined
  }
  const now = settled(getState())
  if (now !== undefined) {
    return now
  }
  return new Promise((resolve) => {
    const unsubscribe = subscribe((next) => {
      const result = settled(next)
      if (result !== undefined) {
        unsubscribe()
        resolve(result)
      }
    })
  })
}
