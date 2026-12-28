import type { AppState } from '../../../types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId,
  getRepoExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import type { WorktreePurgeTarget } from './worktree-purge-target'
import { getFolderWorkspaceHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { getRepoHostSummaries } from '../listing/worktree-host-ownership'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  getOpenFileExecutionHostId,
  hasOpenFileExecutionHostEvidence
} from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { getBrowserPageRemoteOwnerEnvironmentId } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { collectPtyIdsForTab } from '../../../terminals/retirement/terminal-tab-retirement'
import {
  worktreePurgePublishers,
  type PurgePublisher
} from '../../../repos/repo-removal-publisher-index'

function purgedPublisherMatcher(
  s: AppState,
  repoId: string,
  purgedHosts: ReadonlySet<ExecutionHostId>
) {
  const positions = new Map([...purgedHosts].map((hostId, index) => [hostId, index]))
  const runtimeHostsByEnvironment = new Map<string, ExecutionHostId>()
  for (const hostId of purgedHosts) {
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind === 'runtime' && !runtimeHostsByEnvironment.has(parsed.environmentId)) {
      runtimeHostsByEnvironment.set(parsed.environmentId, hostId)
    }
  }
  return (row: PurgePublisher): ExecutionHostId | undefined => {
    if (row.runtimeOwnerEnvironmentId) {
      return runtimeHostsByEnvironment.get(row.runtimeOwnerEnvironmentId)
    }
    if (row.hostId) {
      return purgedHosts.has(row.hostId) ? row.hostId : undefined
    }
    const localPosition = positions.get(LOCAL_EXECUTION_HOST_ID)
    if (localPosition === 0 || purgedHosts.size === 0) {
      return localPosition === 0 ? LOCAL_EXECUTION_HOST_ID : undefined
    }
    // Only legacy unhosted rows can need the sole-repo-owner fallback.
    const soleOwner = getRepoHostSummaries(s.repos).get(repoId)?.onlyHostId
    const ownerPosition = soleOwner ? positions.get(soleOwner) : undefined
    return ownerPosition !== undefined &&
      (localPosition === undefined || ownerPosition < localPosition)
      ? soleOwner
      : localPosition !== undefined
        ? LOCAL_EXECUTION_HOST_ID
        : undefined
  }
}

/** Hosts named by restored ownership or live/stamped surfaces under a folder workspace. */
function collectFolderSurfaceOwners(
  s: AppState,
  workspaceId: string,
  browserPages: boolean
): ExecutionHostId[] {
  const hosts = new Set<ExecutionHostId>()
  const add = (hostId: string | null | undefined): void => {
    const parsed = parseExecutionHostId(hostId)
    if (parsed) {
      hosts.add(parsed.id)
    }
  }
  add(s.restoredRuntimeHostIdByWorkspaceSessionKey?.[workspaceId])
  for (const tab of s.unifiedTabsByWorktree?.[workspaceId] ?? []) {
    if (tab.contentType === 'browser' && !browserPages) {
      continue
    }
    const pages =
      tab.contentType === 'browser' ? (s.browserPagesByWorkspace?.[tab.entityId] ?? []) : []
    if (
      !pages.some(
        (p) =>
          getBrowserPageRemoteOwnerEnvironmentId(s, p) !== null ||
          p.browserRuntimeEnvironmentId === null
      )
    ) {
      add(tab.executionHostId)
    }
  }
  for (const tab of s.tabsByWorktree?.[workspaceId] ?? []) {
    const live = new Set([...(s.ptyIdsByTabId?.[tab.id] ?? []), ...(tab.ptyId ? [tab.ptyId] : [])])
    for (const ptyId of collectPtyIdsForTab(s, tab.id, tab.ptyId)) {
      const host = getPtyExecutionHost(ptyId)
      if (host && host !== 'foreign') {
        hosts.add(host)
      } else if (host === null && live.has(ptyId)) {
        hosts.add(LOCAL_EXECUTION_HOST_ID)
      }
    }
  }
  for (const workspace of browserPages ? (s.browserTabsByWorktree?.[workspaceId] ?? []) : []) {
    for (const page of s.browserPagesByWorkspace?.[workspace.id] ?? []) {
      const envId = getBrowserPageRemoteOwnerEnvironmentId(s, page)
      if (envId) {
        hosts.add(toRuntimeExecutionHostId(envId))
      } else if (page.browserRuntimeEnvironmentId === null) {
        hosts.add(LOCAL_EXECUTION_HOST_ID)
      }
    }
  }
  for (const file of s.openFiles ?? []) {
    if (file.worktreeId === workspaceId && hasOpenFileExecutionHostEvidence(file)) {
      add(getOpenFileExecutionHostId(file))
    }
  }
  return [...hosts]
}

/** Resolve surviving publishers and purged attribution with listing rules; legacy unstamped and runtime-proxied SSH rows may be the purged copy, not twins. */
function resolvePurgedPublishers(
  s: AppState,
  workspaceId: string,
  purgedHosts: ReadonlySet<ExecutionHostId>,
  browserPages = true
): { survivors: ExecutionHostId[]; attributedHostIds: Map<ExecutionHostId, ExecutionHostId> } {
  const scope = parseWorkspaceKey(workspaceId)
  const attributedHostIds = new Map([...purgedHosts].map((hostId) => [hostId, hostId]))
  if (scope?.type === 'folder') {
    const groups = s.projectGroups ?? []
    const hosts = (selectFolderWorkspaces(s) ?? [])
      .filter((folder) => folder.id === scope.folderWorkspaceId)
      .flatMap((folder) => {
        const groupHosts = groups
          .filter((group) => group.id === folder.projectGroupId)
          .map(getRepoExecutionHostId)
        // Why every group host: an unstamped folder under a group two hosts publish may be either's.
        return folder.executionHostId || folder.connectionId || groupHosts.length === 0
          ? [getFolderWorkspaceHostId(folder, groups)]
          : groupHosts
      })
    // Why surface owners during purge: a surviving host's folder row may not have hydrated yet.
    if (purgedHosts.size > 0) {
      hosts.push(...collectFolderSurfaceOwners(s, workspaceId, browserPages))
    }
    return {
      survivors: [...new Set(hosts)].filter((hostId) => !purgedHosts.has(hostId)),
      attributedHostIds
    }
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const rows = worktreePurgePublishers(s, worktreeId).rows()
  const matchPurgedHost = purgedPublisherMatcher(s, repoId, purgedHosts)
  const survivors = new Set<ExecutionHostId>()
  for (const row of rows) {
    const purgedHost = matchPurgedHost(row)
    if (purgedHost) {
      // Why: a copy reached through a paired runtime stamps its tabs with its own SSH host.
      if (row.hostId && !purgedHosts.has(row.hostId)) {
        attributedHostIds.set(purgedHost, row.hostId)
      }
      continue
    }
    survivors.add(
      row.hostId ??
        (row.runtimeOwnerEnvironmentId
          ? toRuntimeExecutionHostId(row.runtimeOwnerEnvironmentId)
          : LOCAL_EXECUTION_HOST_ID)
    )
  }
  for (const [purgedHost, attributedHostId] of attributedHostIds) {
    // Why: a surviving copy sharing the SSH host makes the SSH stamp ambiguous, so keep attribution on the removed runtime.
    if (attributedHostId !== purgedHost && survivors.has(attributedHostId)) {
      attributedHostIds.set(purgedHost, purgedHost)
    }
  }
  return {
    survivors: [...survivors].filter((hostId) => !purgedHosts.has(hostId)),
    attributedHostIds
  }
}

/** Every host whose listing publishes this id; empty when no row names it. */
export function workspacePublishingHosts(s: AppState, workspaceId: string): ExecutionHostId[] {
  return resolvePurgedPublishers(s, workspaceId, new Set()).survivors
}

/** Hosts outside the purge that publish this id or, for a folder, still hold its surfaces. */
export function workspaceSurvivingHosts(
  s: AppState,
  workspaceId: string,
  purgedHosts: ReadonlySet<ExecutionHostId>
): ExecutionHostId[] {
  return resolvePurgedPublishers(s, workspaceId, purgedHosts).survivors
}

/** The hosts with a copy of this workspace besides `selected`. A page only shows a file, so it is no
 *  copy, and this computer lists every copy it has, so its surfaces alone are none either. */
export function workspaceOtherCopyHosts(
  s: AppState,
  workspaceId: string,
  selected: ReadonlySet<ExecutionHostId>
): ExecutionHostId[] {
  const listed = new Set(workspacePublishingHosts(s, workspaceId))
  return resolvePurgedPublishers(s, workspaceId, selected, false).survivors.filter(
    (hostId) => listed.has(hostId) || parseExecutionHostId(hostId)?.kind === 'runtime'
  )
}

/** Per attributed host, its twin ids with the hosts that still publish them. */
export type HostTwinPurgeScopes = Map<ExecutionHostId, Map<string, ExecutionHostId[]>>

/** Host targets whose id a host outside the purge still publishes. A raw id for the same id wins. */
export function collectHostTwinPurgeScopes(
  s: AppState,
  targets: readonly WorktreePurgeTarget[]
): HostTwinPurgeScopes {
  const rawIds = new Set(targets.filter((target) => !target.hostId).map((target) => target.id))
  const purgedHostsById = new Map<string, Set<ExecutionHostId>>()
  for (const { id, hostId } of targets) {
    if (hostId && !rawIds.has(id)) {
      purgedHostsById.set(id, (purgedHostsById.get(id) ?? new Set()).add(hostId))
    }
  }
  const scopes: HostTwinPurgeScopes = new Map()
  for (const [id, purgedHosts] of purgedHostsById) {
    const { survivors, attributedHostIds } = resolvePurgedPublishers(s, id, purgedHosts)
    if (survivors.length === 0) {
      continue
    }
    for (const hostId of purgedHosts) {
      const attributedHostId = attributedHostIds.get(hostId) ?? hostId
      const scope = scopes.get(attributedHostId) ?? new Map<string, ExecutionHostId[]>()
      scopes.set(attributedHostId, scope.set(id, survivors))
    }
  }
  return scopes
}
