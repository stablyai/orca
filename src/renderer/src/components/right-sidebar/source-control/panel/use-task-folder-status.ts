import { useCallback, useEffect, useRef, useState } from 'react'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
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
import { useAppStore } from '@/store'
import {
  ORCA_EDITOR_FILE_SAVED_EVENT,
  type EditorFileSavedDetail
} from '@/components/editor/autosave/editor-autosave'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export type TaskFolderStatusFailure = { kind: 'outdated-host' } | { kind: 'failed'; reason: string }

export function useTaskFolderStatus(
  route: TaskFolderSourceControlRoute,
  taskFolderRoot: string,
  member: TaskFolderMemberCheckout,
  enabled = true
) {
  const [snapshot, setSnapshot] = useState<MultiRepoWorkspaceStatusSnapshot | null>(null)
  const [failure, setFailure] = useState<TaskFolderStatusFailure | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  // Changes made while disabled (e.g. the panel's own commit or push) postdate the held snapshot.
  const [stale, setStale] = useState(false)
  const generation = useRef(0)
  const snapshotGenerations = useRef(new WeakMap<MultiRepoWorkspaceStatusSnapshot, number>())
  const isCurrentSnapshot = useCallback(
    (value: MultiRepoWorkspaceStatusSnapshot | null) =>
      value === null || snapshotGenerations.current.get(value) === generation.current,
    []
  )
  const invalidateStatus = useCallback(() => {
    generation.current++
  }, [])
  const refresh = useRef<((wake: boolean) => void) | null>(null)
  const loadStatus = useCallback(() => refresh.current?.(false), [])
  // The user's Refresh or Retry: it may start members' stopped WSL distros (E9).
  const refreshStatus = useCallback(() => refresh.current?.(true), [])

  useEffect(() => {
    if (!enabled) {
      setStale(true)
      return
    }
    let disposed = false
    let reading = false
    let queued: 'event' | 'load' | 'wake' | undefined
    let aggregateHost = false
    let burstDeadline = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const roots = new Set(
      [taskFolderRoot, member.checkoutPath].map(normalizeRuntimePathForComparison)
    )
    const environment = route.target.kind === 'environment' ? route.target.environmentId : null
    // One in-flight scan plus one trailing read even during sustained agent writes.
    async function read(reason: 'event' | 'load' | 'wake'): Promise<void> {
      if (reading) {
        if (!queued || reason === 'wake' || (reason === 'load' && queued === 'event')) {
          queued = reason
        }
        return
      }
      clearTimeout(timer)
      timer = undefined
      reading = true
      const readGeneration = generation.current
      setRefreshing(true)
      try {
        const next = await getTaskFolderStatus(
          route,
          { workspaceRoot: taskFolderRoot, members: [member], memberRootPath: member.checkoutPath },
          reason === 'wake'
        )
        // Older hosts ignore the selector. Never repeat an aggregate read on background events.
        aggregateHost = next.repositories.some((repo) => repo.rootPath !== member.checkoutPath)
        if (aggregateHost) {
          clearTimeout(timer)
          timer = undefined
        }
        if (!disposed && readGeneration === generation.current) {
          snapshotGenerations.current.set(next, readGeneration)
          setSnapshot(next)
          setStale(false)
          setFailure(null)
        }
      } catch (error) {
        if (!disposed && readGeneration === generation.current) {
          setFailure(
            isUnknownTaskFolderMethodError(error)
              ? { kind: 'outdated-host' }
              : { kind: 'failed', reason: readIpcErrorDetail(error) ?? String(error) }
          )
        }
      }
      reading = false
      if (!disposed) {
        const next = queued
        queued = undefined
        if (next && (next !== 'event' || (!aggregateHost && isWindowVisible()))) {
          void read(next)
        } else {
          setRefreshing(false)
        }
      }
    }
    function schedule(): void {
      if (aggregateHost || !isWindowVisible() || queued) {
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
        void read('event')
        return
      }
      const delay = Math.min(350, burstDeadline - now)
      timer = setTimeout(() => {
        timer = undefined
        if (isWindowVisible()) {
          void read('event')
        }
      }, delay)
    }
    const fileChange = (event: WindowEventMap['orca:worktree-file-change']): void => {
      const { payload, runtimeEnvironmentId } = event.detail
      if (
        environment === runtimeEnvironmentId &&
        roots.has(normalizeRuntimePathForComparison(payload.worktreePath))
      ) {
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
        schedule()
      }
    }
    const command = (event: Event): void => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      const detail: TerminalCommandFinishedEventDetail | undefined = event.detail
      if (detail?.worktreeId === route.worktreeId) {
        schedule()
      }
    }
    const repoChange = ({ repoId }: { repoId: string }): void => {
      if (member.repoId === repoId) {
        schedule()
      }
    }
    const bridge = environment === null ? window.api?.worktrees : undefined
    const stopHead = bridge?.onHeadIdentitiesChanged?.(repoChange)
    const stopMetadata = bridge?.onGitStatusMetadataChanged?.(repoChange)
    const onVisibilityChange = (): void => {
      if (isWindowVisible() && !aggregateHost) {
        void read('event')
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, fileChange)
    window.addEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, save)
    window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, command)
    refresh.current = (wake) => void read(wake ? 'wake' : 'load')
    loadStatus()
    return () => {
      disposed = true
      refresh.current = null
      clearTimeout(timer)
      stopHead?.()
      stopMetadata?.()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, fileChange)
      window.removeEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, save)
      window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, command)
    }
  }, [enabled, route, taskFolderRoot, member, loadStatus])

  return {
    snapshot,
    stale,
    failure,
    loadStatus,
    refreshStatus,
    refreshing,
    invalidateStatus,
    isCurrentSnapshot
  }
}
