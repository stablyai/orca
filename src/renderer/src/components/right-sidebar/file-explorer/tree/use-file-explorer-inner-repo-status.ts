import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useRepoSshGate } from '@/lib/workspace/catalog/use-repo-ssh-gate'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { getRuntimeGitSubmoduleStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { areGitStatusEntriesEqual } from '@/store/slices/editor/git/git-status-reconciliation'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import type { Repo } from '#shared/repository/repo-types'
import { GIT_SUBMODULE_WORKING_TREE_STATUS_RUNTIME_CAPABILITY } from '#shared/source-control/runtime/source-control-runtime-capabilities'
import { useGitStatusFileWatchRefresh } from '../../source-control/sync/git-status-file-watch-refresh'
import { useGitStatusPushSignalRefresh } from '../../source-control/sync/git-status-push-signal-refresh'
import {
  createGitStatusRefreshScheduler,
  type GitStatusRefreshScheduler
} from '../../source-control/sync/git-status-refresh-scheduler'
import { useGitStatusTurnCompletion } from '../../source-control/sync/use-git-status-turn-completion'
import { useGitStatusWindowPresence } from '../../source-control/sync/use-git-status-window-presence'
import { GIT_STATUS_CADENCE } from '../../source-control/sync/use-worktree-git-status-observation'
import { useWorktreeGitOwnerTarget } from '../../source-control/sync/worktree-git-owner-target'
import type { FileExplorerRowProjection } from './file-explorer-row-projection'
import {
  createInnerRepoStatus,
  innerReposHoldingChanges,
  openInnerRepos,
  type InnerRepoStatuses
} from './inner-repo-status'

type InnerRepoReader = {
  scheduler: GitStatusRefreshScheduler
  /** What the workspace's own status said at the last read; null to read again. */
  reportedRow: string | null
  /** Past the entry limit file saves no longer read it again. */
  didHitLimit: boolean
  /** The next read follows an edit in this repo or Refresh; others queue after the workspace's status. */
  isUrgent: boolean
}

const NO_STATUSES: InnerRepoStatuses = new Map()
const NO_REPOS: ReturnType<typeof openInnerRepos> = new Map()

/** Passes the signals for the workspace's own status on to every open repo. */
function createSharedScheduler(
  readers: ReadonlyMap<string, InnerRepoReader>
): GitStatusRefreshScheduler {
  const each = (act: (scheduler: GitStatusRefreshScheduler) => void) => () =>
    readers.forEach(({ scheduler }) => act(scheduler))
  const signal = each((scheduler) => scheduler.signal())
  return {
    signal,
    // A commit made in another app writes only inside .git, which the file watch leaves out.
    retime: signal,
    refreshNow: each((scheduler) => scheduler.refreshNow()),
    pause: each((scheduler) => scheduler.pause()),
    resumeSafety: each((scheduler) => scheduler.resumeSafety()),
    suspendSafety: each((scheduler) => scheduler.suspendSafety()),
    dispose: each((scheduler) => scheduler.dispose())
  }
}

/** Reads the own changes of each submodule or inner repo that is open in a shown Files tree. */
export function useFileExplorerInnerRepoStatus({
  activeRepo,
  activeWorktreeId,
  displayRoot,
  entries,
  expanded,
  ignoreCase,
  rowProjection,
  worktreePath
}: {
  activeRepo: Repo | null
  activeWorktreeId: string | null
  /** The folder Files is scoped to, by its path in the workspace. */
  displayRoot?: string | null
  entries: readonly GitStatusEntry[]
  expanded: ReadonlySet<string>
  ignoreCase: boolean
  rowProjection: FileExplorerRowProjection
  /** Null while the tree is hidden. */
  worktreePath: string | null
}): { innerRepoStatuses: InnerRepoStatuses; refreshInnerRepos: () => void } {
  const hostId = useAppStoreFields(workspaceOwnerKeys, (state) =>
    getExecutionHostIdForWorktree(state, activeWorktreeId)
  )
  const ssh = useRepoSshGate(activeRepo ?? {})
  const reported = useMemo(
    () => openInnerRepos(entries, ignoreCase, expanded, rowProjection, displayRoot),
    [entries, ignoreCase, expanded, rowProjection, displayRoot]
  )
  const ownerTarget = useWorktreeGitOwnerTarget(
    worktreePath !== null && reported.size > 0 ? activeWorktreeId : null,
    hostId
  )
  const hostSupport = useStructuredAgentSessionHostCapabilityState(
    ownerTarget,
    GIT_SUBMODULE_WORKING_TREE_STATUS_RUNTIME_CAPABILITY,
    true
  )
  // An older host would also name files that only differ between two submodule commits.
  const open = hostSupport === 'unsupported' ? NO_REPOS : reported
  const canRead =
    worktreePath !== null &&
    (hostSupport !== 'unknown' || reported.size === 0) &&
    (!ssh.connectionId || ssh.status === 'connected')
  const isReading = canRead && open.size > 0
  const scope = `${hostId}\0${activeWorktreeId}`
  const [shown, setShown] = useState({ scope, statuses: NO_STATUSES })
  const hasShown = shown.statuses.size > 0
  const [readers] = useState(() => new Map<string, InnerRepoReader>())
  const [sharedScheduler] = useState(() => createSharedScheduler(readers))
  const schedulerRef = useRef(sharedScheduler)

  // Before the effect that starts reads: a paused scheduler ignores them.
  useGitStatusWindowPresence(schedulerRef, isReading, null)

  useEffect(
    () => () => {
      sharedScheduler.dispose()
      readers.clear()
    },
    [readers, scope, sharedScheduler]
  )
  useEffect(() => {
    if (!canRead || !activeWorktreeId) {
      readers.forEach((reader) => (reader.reportedRow = null))
      return
    }
    for (const [path, reader] of readers) {
      if (!open.has(path)) {
        reader.scheduler.dispose()
        readers.delete(path)
      }
    }
    const read = async (path: string, signal: AbortSignal): Promise<void> => {
      const reader = readers.get(path)
      const copy = resolveWorktreeGitCopyNow(activeWorktreeId, hostId)
      if (!reader || !copy) {
        return
      }
      const admissionTier = reader.isUrgent ? 'status' : 'background'
      reader.isUrgent = false
      const result = await getRuntimeGitSubmoduleStatus(
        {
          target: copy.transport,
          worktreeId: activeWorktreeId,
          worktreePath,
          connectionId: copy.connectionId
        },
        path,
        'unstaged',
        { uncommittedOnly: true, admissionTier, signal }
      )
      // A failed read keeps the last rows. Without its .git, Git answers for the repo around it.
      const isOtherRepo = result.entries.some((entry) => entry.path.startsWith('../'))
      if (signal.aborted || result.readError !== undefined || isOtherRepo) {
        return
      }
      reader.didHitLimit = result.didHitLimit === true
      setShown((previous) => {
        const statuses = previous.scope === scope ? previous.statuses : NO_STATUSES
        const before = statuses.get(path)
        return before &&
          before.ignoreCase === (result.ignoreCase === true) &&
          areGitStatusEntriesEqual(before.entries, result.entries)
          ? previous
          : {
              scope,
              statuses: new Map(statuses).set(path, createInnerRepoStatus(result))
            }
      })
    }
    for (const [path, reportedRow] of open) {
      const reader = readers.get(path) ?? {
        scheduler: createGitStatusRefreshScheduler(
          ({ signal }) => read(path, signal),
          GIT_STATUS_CADENCE
        ),
        reportedRow: null,
        didHitLimit: false,
        isUrgent: false
      }
      readers.set(path, reader)
      if (reader.reportedRow !== reportedRow && isWindowVisible()) {
        reader.scheduler.refreshNow()
      }
      reader.reportedRow = reportedRow
    }
    // A closed folder forgets its status, so opening it again never shows an old one.
    if (hasShown) {
      setShown((previous) => {
        const isSameScope = previous.scope === scope
        const kept = [...previous.statuses].filter(([path]) => isSameScope && open.has(path))
        return isSameScope && kept.length === previous.statuses.size
          ? previous
          : { scope, statuses: new Map(kept) }
      })
    }
  }, [activeWorktreeId, canRead, hasShown, hostId, open, readers, scope, worktreePath])

  useGitStatusTurnCompletion(ownerTarget, hostId, activeWorktreeId, isReading, schedulerRef)
  useGitStatusPushSignalRefresh({
    activeExecutionHostId: hostId,
    activeRepoId: null,
    activeWorktreeId,
    activeWorktreePath: null,
    enabled: isReading,
    fetchStatus: sharedScheduler.signal
  })
  useGitStatusFileWatchRefresh({
    activeConnectionId: null,
    activeRepoSupportsGit: true,
    activeWorktreeId: isReading ? activeWorktreeId : null,
    enabled: isReading,
    fetchStatus: (changes) => {
      const changed = innerReposHoldingChanges(changes, worktreePath ?? '', readers.keys())
      for (const path of changed) {
        const reader = readers.get(path)
        if (reader && !reader.didHitLimit) {
          reader.isUrgent = reader.isUrgent || changed.length === 1
          reader.scheduler.signal()
        }
      }
    },
    gitStatusHugeByWorktree: undefined,
    interactiveConsumerVisible: true,
    isConnectionReady: () => true,
    ownerScoped: true,
    worktreePath
  })
  const refreshInnerRepos = useCallback(
    () =>
      readers.forEach((reader) => {
        reader.isUrgent = true
        reader.scheduler.refreshNow({ bypassPacing: true })
      }),
    [readers]
  )

  return {
    innerRepoStatuses:
      shown.scope === scope && hostSupport !== 'unsupported' ? shown.statuses : NO_STATUSES,
    refreshInnerRepos
  }
}
