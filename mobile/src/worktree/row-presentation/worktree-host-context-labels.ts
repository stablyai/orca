import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  isLocalExecutionHost,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getHostContextLabel,
  getMixedHostContextLabels as getSharedMixedHostContextLabels,
  type HostContextLabelSources
} from '#shared/worktree/row-display/host-context-labels'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Translate } from '../../i18n/mobile-i18n'

import type { ExecutionHostHealth } from '#shared/execution-host/execution-host-health'
import type { Worktree, WorktreeHostContextView } from '../workspace-list/workspace-list-types'
import { getHostHealthBadgeLabel } from '../execution-hosts/worktree-host-health'

type HostLabelSources = {
  /** Host id per repo id from repo.list; rows from hosts that predate `hostId` fall back to it. */
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
  /** User-facing labels for non-local hosts: SSH target labels, then per-host display overrides. */
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
  /** The paired host's own platform; the phone's platform must never name the desktop. */
  hostPlatform: NodeJS.Platform | null
  /** Health per host the desktop reports one for; an absent host keeps the bare label. */
  hostHealthById: ReadonlyMap<ExecutionHostId, ExecutionHostHealth>
  /** A host's own badge word, over its health's; older desktops send none. */
  hostHealthLabelById?: ReadonlyMap<ExecutionHostId, string>
}

export function buildRepoHostIdByRepoId(
  repos: readonly { id: string; connectionId?: string | null; executionHostId?: string | null }[]
): Map<string, ExecutionHostId> {
  return new Map(repos.map((repo) => [repo.id, getRepoExecutionHostId(repo)]))
}

/** The host's label with this computer's built-in name in the UI language; names set on the host stay literal. */
export function getTranslatedHostContextLabel(
  hostId: ExecutionHostId,
  sources: HostContextLabelSources,
  t: Translate
): string {
  if (sources.hostLabelById?.get(hostId)?.trim() || !isLocalExecutionHost(hostId)) {
    return getHostContextLabel(hostId, sources)
  }
  if (sources.hostPlatform === 'darwin') {
    return t('hostScreen.workspaceOptionsSheet.localMac', 'Local Mac')
  }
  if (sources.hostPlatform === 'win32') {
    return t('hostScreen.workspaceOptionsSheet.localWindows', 'Local Windows')
  }
  if (sources.hostPlatform === 'linux') {
    return t('hostScreen.workspaceOptionsSheet.localLinux', 'Local Linux')
  }
  return t('hostScreen.workspaceOptionsSheet.thisComputer', 'This computer')
}

export function resolveWorktreeHostId(
  worktree: Pick<Worktree, 'hostId' | 'repoId'>,
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
): ExecutionHostId {
  return (
    normalizeExecutionHostId(worktree.hostId) ??
    repoHostIdByRepoId.get(worktree.repoId) ??
    LOCAL_EXECUTION_HOST_ID
  )
}

function getResolvedWorktreeRowIdentity(
  worktree: Pick<Worktree, 'worktreeId' | 'hostId' | 'repoId'>,
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
): string {
  return composeWorktreeHostIdentity(
    resolveWorktreeHostId(worktree, repoHostIdByRepoId),
    worktree.worktreeId
  )
}

// Match desktop mixed-host badges; single-host lists need no repeated label.
function getWorktreeHostContextLabels(
  worktrees: readonly Worktree[],
  sources: HostLabelSources
): Map<string, string> | undefined {
  return getSharedMixedHostContextLabels(worktrees, {
    getHostId: (worktree) => resolveWorktreeHostId(worktree, sources.repoHostIdByRepoId),
    // Resolve repo ownership for legacy rows so same-id worktrees on different hosts cannot overwrite labels.
    getIdentity: (worktree) => getResolvedWorktreeRowIdentity(worktree, sources.repoHostIdByRepoId),
    sources
  })
}

/** A workspace an orchestration worker runs in: its rows name the host even when every row shares it. */
export function isWorkerWorkspace(worktree: Pick<Worktree, 'agents'>): boolean {
  return (worktree.agents ?? []).some((agent) => Boolean(agent.taskTitle || agent.parentPaneKey))
}

/** Each row's host context, looked up beside the row rather than written onto it. */
export type WorktreeHostContextOf = (row: Worktree) => WorktreeHostContextView | undefined

export const NO_WORKTREE_HOST_CONTEXT: WorktreeHostContextOf = () => undefined

export function buildWorktreeHostContextOf(
  worktrees: readonly Worktree[],
  desktopSources: HostLabelSources,
  t: Translate
): WorktreeHostContextOf {
  const sources: HostLabelSources = {
    ...desktopSources,
    hostLabelById: new Map(desktopSources.hostLabelById).set(
      LOCAL_EXECUTION_HOST_ID,
      getTranslatedHostContextLabel(LOCAL_EXECUTION_HOST_ID, desktopSources, t)
    )
  }
  const labels = getWorktreeHostContextLabels(worktrees, sources)
  // Why: the desktop card shows SSH status on any host count, so an unhealthy host is named even alone.
  const anyUnhealthy =
    [...sources.hostHealthById.values()].some((health) => getHostHealthBadgeLabel(health, t)) ||
    (sources.hostHealthLabelById?.size ?? 0) > 0
  if (!labels && !anyUnhealthy && !worktrees.some(isWorkerWorkspace)) {
    return NO_WORKTREE_HOST_CONTEXT
  }
  return (worktree) => {
    const hostContextHostId = resolveWorktreeHostId(worktree, sources.repoHostIdByRepoId)
    const hostContextHealthLabel =
      sources.hostHealthLabelById?.get(hostContextHostId) ??
      getHostHealthBadgeLabel(sources.hostHealthById.get(hostContextHostId), t)
    const worker = isWorkerWorkspace(worktree)
    const hostContextLabel = labels
      ? (labels.get(getResolvedWorktreeRowIdentity(worktree, sources.repoHostIdByRepoId)) ??
        (worker ? getHostContextLabel(hostContextHostId, sources) : undefined))
      : (hostContextHealthLabel || worker) && getHostContextLabel(hostContextHostId, sources)
    if (!hostContextLabel) {
      return undefined
    }
    return {
      hostContextLabel,
      hostContextHostId,
      ...(hostContextHealthLabel ? { hostContextHealthLabel } : {})
    }
  }
}
