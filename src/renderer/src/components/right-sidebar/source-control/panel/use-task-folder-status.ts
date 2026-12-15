import { useCallback, useEffect, useRef, useState } from 'react'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import {
  getTaskFolderStatus,
  isUnknownTaskFolderMethodError,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import {
  ORCA_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/lib/terminal/output/terminal-command-finished-event'
import { createDeadlineTimer } from '@/lib/send-retry-scheduling'
import { useAppStore } from '@/store'
import {
  ORCA_EDITOR_FILE_SAVED_EVENT,
  type EditorFileSavedDetail
} from '@/components/editor/autosave/editor-autosave'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export type TaskFolderStatusFailure = { kind: 'outdated-host' } | { kind: 'failed'; reason: string }

function mergeStatus(
  previous: MultiRepoWorkspaceStatusSnapshot,
  next: MultiRepoWorkspaceStatusSnapshot,
  requested: Set<string>
): MultiRepoWorkspaceStatusSnapshot {
  // Missing requested members must disappear. Older hosts may return more than requested.
  const updated = new Set(next.repositories.map((repo) => repo.rootPath))
  const repositories = [
    ...previous.repositories.filter(
      (repo) => !requested.has(repo.rootPath) && !updated.has(repo.rootPath)
    ),
    ...next.repositories
  ]
  return {
    ...next,
    repositories,
    totalChangedFiles: repositories.reduce((sum, repo) => sum + repo.changes.length, 0)
  }
}

export function useTaskFolderStatus(
  route: TaskFolderSourceControlRoute,
  taskFolderRoot: string,
  members: readonly TaskFolderMemberCheckout[],
  enabled = true
) {
  const [snapshot, setSnapshot] = useState<MultiRepoWorkspaceStatusSnapshot | null>(null)
  const [failure, setFailure] = useState<TaskFolderStatusFailure | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const refresh = useRef<(() => void) | null>(null)
  const loadStatus = useCallback(() => refresh.current?.(), [])

  useEffect(() => {
    if (!enabled) {
      return
    }
    let disposed = false
    let reading = false
    let queued = false
    let burstDeadline = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const roots = new Set(
      [taskFolderRoot, ...members.map((m) => m.checkoutPath)].map(normalizeRuntimePathForComparison)
    )
    const checkouts = members
      .filter((m) => m.kind === 'git')
      .map((member) => ({
        member,
        contains: createNormalizedPathInsideOrEqualMatcher(member.checkoutPath)
      }))
    let current: MultiRepoWorkspaceStatusSnapshot | null = null
    let dirty = new Set<string>()
    let full = true
    const commandTimer = createDeadlineTimer(() => {
      full = true
      schedule()
    })
    const environment = route.target.kind === 'environment' ? route.target.environmentId : null
    // One in-flight scan plus one trailing read even during sustained agent writes.
    async function read(): Promise<void> {
      if (reading) {
        queued = true
        return
      }
      clearTimeout(timer)
      timer = undefined
      queued = false
      reading = true
      const requested = current && !full ? dirty : undefined
      if (!requested) {
        commandTimer.cancel()
      }
      dirty = new Set()
      full = false
      setRefreshing(true)
      try {
        const next = await getTaskFolderStatus(
          route,
          { workspaceRoot: taskFolderRoot, members },
          requested && [...requested]
        )
        if (!disposed) {
          current = current && requested ? mergeStatus(current, next, requested) : next
          setSnapshot(current)
          setFailure(null)
        }
      } catch (error) {
        if (!disposed) {
          current = null
          setFailure(
            isUnknownTaskFolderMethodError(error)
              ? { kind: 'outdated-host' }
              : { kind: 'failed', reason: readIpcErrorDetail(error) ?? String(error) }
          )
        }
      }
      reading = false
      if (!disposed) {
        if (queued && isWindowVisible()) {
          void read()
        } else {
          setRefreshing(false)
        }
      }
    }
    function schedule(): void {
      if (!isWindowVisible() || queued || (!full && !dirty.size)) {
        return
      }
      const now = performance.now()
      if (timer === undefined) {
        burstDeadline = now + 2000
      } else {
        clearTimeout(timer)
      }
      if (now >= burstDeadline) {
        timer = undefined
        void read()
        return
      }
      const delay = Math.min(350, burstDeadline - now)
      timer = setTimeout(() => {
        timer = undefined
        if (isWindowVisible()) {
          void read()
        }
      }, delay)
    }
    function markPath(path: string): void {
      const normalized = normalizeRuntimePathForComparison(path)
      for (const { member, contains } of checkouts) {
        if (contains(normalized)) {
          dirty.add(member.checkoutPath)
        }
      }
    }
    const fileChange = (event: WindowEventMap['orca:worktree-file-change']): void => {
      const { payload, runtimeEnvironmentId } = event.detail
      if (
        environment === runtimeEnvironmentId &&
        roots.has(normalizeRuntimePathForComparison(payload.worktreePath))
      ) {
        for (const change of payload.events) {
          if (change.kind === 'overflow') {
            full = true
            break
          }
          markPath(change.absolutePath)
          if (change.oldAbsolutePath) {
            markPath(change.oldAbsolutePath)
          }
        }
        schedule()
      }
    }
    const save = (event: Event): void => {
      if (!(event instanceof CustomEvent) || !event.detail) {
        return
      }
      const { fileId }: EditorFileSavedDetail = event.detail
      const file = useAppStore.getState().openFiles.find((entry) => entry.id === fileId)
      if (
        file?.worktreeId === route.worktreeId &&
        (file.runtimeEnvironmentId ?? null) === environment
      ) {
        markPath(file.filePath)
        schedule()
      }
    }
    const command = (event: Event): void => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      const detail: TerminalCommandFinishedEventDetail | undefined = event.detail
      // OSC completion has no member path. Batch these hints independently from scoped edits.
      if (detail?.worktreeId === route.worktreeId && isWindowVisible()) {
        commandTimer.scheduleBy(Date.now() + 15_000)
      }
    }
    const repoChange = ({ repoId }: { repoId: string }): void => {
      for (const { member } of checkouts) {
        if (member.repoId === repoId) {
          dirty.add(member.checkoutPath)
        }
      }
      schedule()
    }
    const bridge = environment === null ? window.api?.worktrees : undefined
    const stopHead = bridge?.onHeadIdentitiesChanged?.(repoChange)
    const stopMetadata = bridge?.onGitStatusMetadataChanged?.(repoChange)
    window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, fileChange)
    window.addEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, save)
    window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, command)
    refresh.current = () => {
      full = true
      void read()
    }
    // A companion may have no dedicated watcher, especially on paired hosts.
    const stop = installWindowVisibilityInterval({
      run: loadStatus,
      intervalMs: 60_000,
      slowWhileUnfocused: true
    })
    if (!isWindowVisible()) {
      loadStatus()
    }
    return () => {
      disposed = true
      refresh.current = null
      clearTimeout(timer)
      commandTimer.cancel()
      stop()
      stopHead?.()
      stopMetadata?.()
      window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, fileChange)
      window.removeEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, save)
      window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, command)
    }
  }, [enabled, route, taskFolderRoot, members, loadStatus])

  return { snapshot, failure, loadStatus, refreshing }
}
