import { useMemo, useState } from 'react'
import type { AppState } from '../../../store/types'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { mergeSnapshotAndSessions } from './workspace-attribution/merge-snapshot-and-sessions'
import { teammateResourceRows } from './workspace-attribution/resource-teammate-rows'
import { createResourceMergeCache } from './workspace-attribution/resource-chat-row-groups'
import {
  resolveResourceFolderWorkspace,
  resolveResourceWorkspaceHost
} from './workspace-attribution/resource-workspace-host'
import type { RuntimeHostResourceSample } from './workspace-attribution/resource-usage-merge-types'
import type { PtyListedSession as DaemonSession } from '../../../../../shared/terminal/pty/lifecycle/pty-listed-session'

import {
  type ResourceSessionBindingInputs,
  countUnboundDaemonSessions
} from './workspace-attribution/resource-session-bindings'
import {
  getResourceManagerAriaLabel,
  getResourceManagerTooltipLines
} from './popover/resource-manager-terminal-copy'
import {
  getCommitPressureToneClass,
  getResourceMemoryMetricCopy
} from './popover/resource-memory-metric-copy'
import { formatMemoryCompact } from './popover/resource-usage-metrics'
import {
  readAgentPaneKeys,
  sharedAgentProcessUsage,
  splitSnapshotByOwner
} from './popover/resource-owner-split'
import {
  findAmbiguousWorktreeIds,
  findDuplicateIds
} from '../../../lib/workspace/ownership/unified-tab-host-ownership'
import { useTranslate } from '../../../i18n/use-translate'
import { getResourceSessionsErrorState } from './resource-sessions-error-state'

export function useResourceUsageDerivedModel({
  open,
  orphansActive = open,
  resourceSnapshot,
  serverHostId,
  sessions,
  resourceSessionBindings,
  repos,
  allWorktrees,
  projectGroups,
  browserTabsByWorktree,
  workspaceSessionReady,
  sessionCount,
  sessionsError,
  sessionsRereading,
  memorySnapshotError,
  snapshot,
  spaceScanReady
}: {
  open: boolean
  orphansActive?: boolean
  /** The shown machine's sample: this computer's, or the shown server's. */
  resourceSnapshot: MemorySnapshot | null
  /** The shown paired server; null shows this computer. */
  serverHostId: RuntimeHostResourceSample['hostId'] | null
  sessions: readonly DaemonSession[]
  resourceSessionBindings: ResourceSessionBindingInputs
  repos: AppState['repos']
  allWorktrees: Worktree[]
  projectGroups: AppState['projectGroups']
  browserTabsByWorktree: AppState['browserTabsByWorktree']
  workspaceSessionReady: boolean
  sessionCount: number | null
  sessionsError: boolean
  /** The terminal list is being read again because it was outdated; it can't back an end action. */
  sessionsRereading: boolean
  memorySnapshotError: string | null
  snapshot: MemorySnapshot | null
  spaceScanReady: boolean
}) {
  const t = useTranslate()
  const repoDisplayNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const repo of repos) {
      const display = repo.displayName?.trim()
      if (display) {
        map.set(repo.id, display)
      }
    }
    const ambiguousGroupIds = findDuplicateIds(projectGroups)
    for (const group of projectGroups) {
      if (!ambiguousGroupIds.has(group.id)) {
        map.set(`folder-workspace:${group.id}`, group.name)
      }
    }
    return map
  }, [repos, projectGroups])

  // Use execution-host metadata for SSH status; an absent sample cannot establish remoteness.
  const repoConnectionIdById = useMemo(() => {
    const map = new Map<string, string | null>()
    for (const repo of repos) {
      map.set(repo.id, repo.connectionId ?? null)
    }
    return map
  }, [repos])

  // Why: runtime-hosted repos have no local samples or killable sessions; their rows come only from that server's own samples.
  const repoRuntimeHostIdById = useMemo(() => {
    const map = new Map<string, string>()
    for (const repo of repos) {
      const parsed = parseExecutionHostId(getRepoExecutionHostId(repo))
      if (parsed?.kind === 'runtime') {
        map.set(repo.id, parsed.id)
      }
    }
    return map
  }, [repos])

  const worktreeById = useMemo(
    () => new Map(allWorktrees.map((worktree) => [worktree.id, worktree])),
    [allWorktrees]
  )
  // Keep duplicate workspace IDs in the catalog; gate host attribution where the resource identity is ambiguous.
  const ambiguousWorktreeIds = useMemo(() => findAmbiguousWorktreeIds(allWorktrees), [allWorktrees])

  const runtimeHostResources = useMemo<RuntimeHostResourceSample[]>(
    () =>
      serverHostId && resourceSnapshot
        ? [{ hostId: serverHostId, worktrees: resourceSnapshot.worktrees }]
        : [],
    [serverHostId, resourceSnapshot]
  )
  // A fresh cache per open, so a closed panel holds no rows.
  const mergeCache = useMemo(() => (open ? createResourceMergeCache() : undefined), [open])
  // Why: skip the merge when closed; the always-mounted segment recomputing on every keystroke-driven store mutation made the app laggy.
  const unifiedRepos = useMemo(
    () =>
      open
        ? mergeSnapshotAndSessions(
            serverHostId ? null : resourceSnapshot,
            sessions,
            {
              // Share all binding inputs with bulk selection so deferred SSH sessions also require single-row kill confirmation.
              ...resourceSessionBindings,
              repoDisplayNameById,
              repoConnectionIdById,
              repoRuntimeHostIdById,
              runtimeHostResources,
              // Embedded browser tabs run in this window, never on a shown server.
              ...(serverHostId ? {} : { browserTabsByWorktree }),
              worktreeById,
              ambiguousWorktreeIds
            },
            t,
            mergeCache
          )
        : [],
    [
      mergeCache,
      open,
      resourceSnapshot,
      serverHostId,
      sessions,
      resourceSessionBindings,
      repoDisplayNameById,
      repoConnectionIdById,
      repoRuntimeHostIdById,
      runtimeHostResources,
      browserTabsByWorktree,
      worktreeById,
      ambiguousWorktreeIds,
      t
    ]
  )

  const teammates = resourceSnapshot?.teammates
  const teammateRows = useMemo(
    () => (open && teammates ? teammateResourceRows(teammates, t) : null),
    [open, teammates, t]
  )

  // Why: open-only and keyed to the 2 s snapshot and daemon inventory; agent status is read here
  // rather than subscribed because it churns many times a second.
  const ownerSplit = useMemo(
    () =>
      open && resourceSnapshot
        ? splitSnapshotByOwner(resourceSnapshot, sessions, readAgentPaneKeys(serverHostId !== null))
        : null,
    [open, resourceSnapshot, sessions, serverHostId]
  )

  // Once per shown sample or host placement change; title and binding churn never rewalk it.
  const sharedAgentUsage = useMemo(() => {
    if (!open || !resourceSnapshot) {
      return null
    }
    const hostCtx = {
      worktreeById,
      ambiguousWorktreeIds,
      repoConnectionIdById,
      repoRuntimeHostIdById
    }
    // The merge leaves out local samples for workspaces a paired machine hosts, chats included; those stay shared.
    return sharedAgentProcessUsage(resourceSnapshot, (worktree) => {
      if (serverHostId) {
        return true
      }
      const repoId =
        resolveResourceFolderWorkspace(hostCtx, worktree.worktreeId)?.repoId ?? worktree.repoId
      return !resolveResourceWorkspaceHost(hostCtx, worktree.worktreeId, repoId).runtimeHostId
    })
  }, [
    open,
    resourceSnapshot,
    serverHostId,
    worktreeById,
    ambiguousWorktreeIds,
    repoConnectionIdById,
    repoRuntimeHostIdById
  ])

  // Why: orphan detection needs daemon inventory; keep it open-only so the closed badge never triggers a background global session scan.
  const orphanCount = useMemo(() => {
    if (!orphansActive || !workspaceSessionReady || sessionsRereading || serverHostId) {
      return 0
    }
    return countUnboundDaemonSessions(sessions, resourceSessionBindings)
  }, [
    orphansActive,
    sessions,
    resourceSessionBindings,
    workspaceSessionReady,
    sessionsRereading,
    serverHostId
  ])

  // Share daemon inventory for open and closed counts; a shown server counts the sessions in its
  // sample, and keeps its last count while Resources is closed, since it is polled only while open.
  const liveServerCount =
    serverHostId && resourceSnapshot
      ? resourceSnapshot.worktrees.reduce((sum, wt) => sum + wt.sessions.length, 0) +
        (resourceSnapshot.unattributedTerminalCount ?? 0)
      : null
  const [lastServerCount, setLastServerCount] = useState({ hostId: '', count: 0 })
  if (
    serverHostId &&
    liveServerCount !== null &&
    (lastServerCount.hostId !== serverHostId || lastServerCount.count !== liveServerCount)
  ) {
    // Why: guarded render-time state update; React retries it before commit.
    setLastServerCount({ hostId: serverHostId, count: liveServerCount })
  }
  const triggerSessionCount = serverHostId
    ? (liveServerCount ?? (lastServerCount.hostId === serverHostId ? lastServerCount.count : null))
    : sessionCount

  const memoryMetricCopy = getResourceMemoryMetricCopy(
    resourceSnapshot?.processMemoryMetric ?? 'rss',
    t
  )
  const { totalPrivateMemory, commitToneClass } = useMemo(() => {
    const privateMemory = resourceSnapshot?.totalPrivateMemory
    return {
      totalPrivateMemory: privateMemory,
      commitToneClass: getCommitPressureToneClass({
        privateMemory,
        hostTotalMemory: resourceSnapshot?.host.totalMemory ?? 0
      })
    }
  }, [resourceSnapshot])
  // Missing commit support on Unix/older hosts means unknown, not zero committed bytes.
  const commitBadgeLabel =
    resourceSnapshot?.processCommitMetric && totalPrivateMemory !== undefined
      ? formatMemoryCompact(totalPrivateMemory)
      : null

  // This computer's daemon and session list say nothing about a shown server.
  const sessionsErrorState = getResourceSessionsErrorState({
    sessionsError,
    memorySnapshotError,
    snapshot
  })
  const daemonUnreachable = !serverHostId && sessionsErrorState.daemonUnreachable
  const sessionsOnlyError = !serverHostId && sessionsErrorState.sessionsOnlyError
  const resourceManagerTooltipLines = getResourceManagerTooltipLines(
    {
      sessionCount: triggerSessionCount,
      spaceScanReady
    },
    t
  )
  const resourceManagerAriaLabel = getResourceManagerAriaLabel(
    {
      sessionCount: triggerSessionCount,
      spaceScanReady
    },
    t
  )

  return {
    unifiedRepos,
    teammateRows,
    ownerSplit,
    // A server that predates sending agents leaves its Agents value unknown, not zero.
    agentsUnknown:
      serverHostId !== null && resourceSnapshot !== null && !resourceSnapshot.agentProcesses,
    sharedAgentUsage,
    orphanCount,
    triggerSessionCount,
    memoryMetricCopy,
    commitToneClass,
    commitBadgeLabel,
    daemonUnreachable,
    sessionsOnlyError,
    resourceManagerTooltipLines,
    resourceManagerAriaLabel
  }
}
