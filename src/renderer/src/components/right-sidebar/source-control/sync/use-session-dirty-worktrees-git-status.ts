import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import type {
  GitPushTarget,
  GitStatusMetadataChangedEvent
} from '../../../../../../shared/worktree/types'
import { isMacAppDataPath } from '@/app-shell/platform/passive-macos-app-data-access'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { ORCA_TERMINAL_COMMAND_FINISHED_EVENT } from '@/lib/terminal/output/terminal-command-finished-event'
import { gitStatusSignalRecipientTest } from './git-status-signal-attribution'
import { refreshGitStatusForWorktree } from './git-status-refresh'

const MIN_REFRESH_GAP_MS = 3000
const SIGNAL_DEBOUNCE_MS = 250

const TRACKED_STORE_KEYS = [
  'activeWorktreeId',
  'structuredChatEditedFilesByPaneKey',
  'unifiedTabsByWorktree',
  'worktreesByRepo',
  'repos',
  'sshConnectionStates'
] as const

type TrackedWorktree = {
  id: string
  repoId: string
  path: string
  normalizedPath: string
  pushTarget?: GitPushTarget
  editSignature: string
}

function collectTrackedInactiveWorktrees(): Map<string, TrackedWorktree> {
  const state = useAppStore.getState()
  const editedByPane = state.structuredChatEditedFilesByPaneKey
  if (!editedByPane || Object.keys(editedByPane).length === 0) {
    return new Map()
  }
  const repoById = new Map(state.repos.map((repo) => [repo.id, repo]))
  const worktreesByRepo = selectWorktreesByRepo(state)
  const result = new Map<string, TrackedWorktree>()

  for (const [repoId, worktrees] of Object.entries(worktreesByRepo)) {
    const repo = repoById.get(repoId)
    if (!repo || !isGitRepoKind(repo)) {
      continue
    }
    const connectionId = repo.connectionId ?? null
    if (connectionId && state.sshConnectionStates.get(connectionId)?.status !== 'connected') {
      continue
    }
    for (const worktree of worktrees) {
      if (
        worktree.id === state.activeWorktreeId ||
        !worktree.path ||
        state.gitStatusHugeByWorktree[worktree.id] ||
        isMacAppDataPath(worktree.path)
      ) {
        continue
      }
      const tabs = state.unifiedTabsByWorktree[worktree.id] ?? []
      let maxEditedAt = -1
      let totalFiles = 0
      for (const tab of tabs) {
        if (!isStructuredTab(tab)) {
          continue
        }
        const files = editedByPane[chatPaneKey(tab.entityId)]
        if (!files?.length) {
          continue
        }
        totalFiles += files.length
        for (const file of files) {
          if (file.editedAt > maxEditedAt) {
            maxEditedAt = file.editedAt
          }
        }
      }
      if (totalFiles === 0) {
        continue
      }
      result.set(worktree.id, {
        id: worktree.id,
        repoId: worktree.repoId,
        path: worktree.path,
        normalizedPath: normalizeRuntimePathForComparison(worktree.path),
        ...(worktree.pushTarget ? { pushTarget: worktree.pushTarget } : {}),
        editSignature: `${totalFiles}:${maxEditedAt}`
      })
    }
  }
  return result
}

/**
 * Keeps `gitStatusByWorktree` current for inactive git worktrees whose sessions have recorded file
 * edits, so sidebar uncommitted-change badges stay accurate and clear on commit/revert/stash.
 */
function installSessionDirtyWorktreesGitStatus(): () => void {
  let disposed = false
  let tracked = new Map<string, TrackedWorktree>()
  const lastEditSignatureByWorktree = new Map<string, string>()
  const lastStartedAtByWorktree = new Map<string, number>()
  const inFlightWorktrees = new Set<string>()
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const pendingFollowUp = new Set<string>()
  const controllers = new Map<string, AbortController>()

  const knownRepoWorktreePaths = (repoId: string): readonly string[] =>
    (selectWorktreesByRepo(useAppStore.getState())[repoId] ?? []).map((wt) => wt.path)

  const cancelWorktree = (worktreeId: string): void => {
    const timer = pendingTimers.get(worktreeId)
    if (timer !== undefined) {
      clearTimeout(timer)
      pendingTimers.delete(worktreeId)
    }
    pendingFollowUp.delete(worktreeId)
    controllers.get(worktreeId)?.abort()
    controllers.delete(worktreeId)
  }

  const runRefresh = (worktreeId: string): void => {
    if (disposed || !isWindowVisible()) {
      return
    }
    const targetWorktree = tracked.get(worktreeId)
    if (!targetWorktree) {
      return
    }
    if (inFlightWorktrees.has(worktreeId)) {
      pendingFollowUp.add(worktreeId)
      return
    }
    const state = useAppStore.getState()
    if (worktreeId === state.activeWorktreeId || state.gitStatusHugeByWorktree[worktreeId]) {
      return
    }
    const executionHostId = getExecutionHostIdForWorktree(state, worktreeId)
    const copy = resolveWorktreeGitCopyNow(worktreeId, executionHostId)
    if (!copy) {
      return
    }
    const controller = new AbortController()
    controllers.set(worktreeId, controller)
    inFlightWorktrees.add(worktreeId)
    lastStartedAtByWorktree.set(worktreeId, Date.now())

    void refreshGitStatusForWorktree({
      target: copy.transport,
      ownerHostId: copy.hostId,
      worktreeId,
      worktreePath: targetWorktree.path,
      connectionId: copy.connectionId,
      pushTarget: targetWorktree.pushTarget,
      deps: {
        setGitStatus: appStoreActions.setGitStatus,
        updateWorktreeGitIdentity: appStoreActions.updateWorktreeGitIdentity,
        setUpstreamStatus: appStoreActions.setUpstreamStatus,
        fetchUpstreamStatus: appStoreActions.fetchUpstreamStatus
      },
      request: {
        admissionTier: 'background',
        reuseLineStats: true,
        signal: controller.signal,
        shouldApply: () =>
          !disposed &&
          !controller.signal.aborted &&
          isWindowVisible() &&
          useAppStore.getState().activeWorktreeId !== worktreeId
      }
    })
      .catch(() => {})
      .finally(() => {
        inFlightWorktrees.delete(worktreeId)
        if (controllers.get(worktreeId) === controller) {
          controllers.delete(worktreeId)
        }
        if (!disposed && pendingFollowUp.delete(worktreeId)) {
          scheduleRefresh(worktreeId)
        }
      })
  }

  const scheduleRefresh = (worktreeId: string): void => {
    if (disposed || !tracked.has(worktreeId) || !isWindowVisible()) {
      return
    }
    if (pendingTimers.has(worktreeId)) {
      return
    }
    const elapsed = Date.now() - (lastStartedAtByWorktree.get(worktreeId) ?? 0)
    const delay = Math.max(SIGNAL_DEBOUNCE_MS, MIN_REFRESH_GAP_MS - elapsed)
    const timer = setTimeout(() => {
      pendingTimers.delete(worktreeId)
      runRefresh(worktreeId)
    }, delay)
    pendingTimers.set(worktreeId, timer)
  }

  const syncTracked = (): void => {
    const next = collectTrackedInactiveWorktrees()
    for (const previousId of tracked.keys()) {
      if (!next.has(previousId)) {
        cancelWorktree(previousId)
        lastEditSignatureByWorktree.delete(previousId)
      }
    }
    tracked = next
    const gitStatusByWorktree = useAppStore.getState().gitStatusByWorktree
    for (const [id, entry] of tracked) {
      const previousSignature = lastEditSignatureByWorktree.get(id)
      lastEditSignatureByWorktree.set(id, entry.editSignature)
      const hasLoadedStatus = Object.hasOwn(gitStatusByWorktree, id)
      if (
        !hasLoadedStatus ||
        (previousSignature !== undefined && previousSignature !== entry.editSignature)
      ) {
        scheduleRefresh(id)
      }
    }
  }

  const onRepoChanged = ({ repoId }: { repoId: string }): void => {
    if (!isWindowVisible()) {
      return
    }
    for (const [id, entry] of tracked) {
      if (entry.repoId === repoId) {
        scheduleRefresh(id)
      }
    }
  }

  const onMetadataChanged = (signal: GitStatusMetadataChangedEvent): void => {
    if (!isWindowVisible()) {
      return
    }
    const isRecipient = gitStatusSignalRecipientTest(signal, knownRepoWorktreePaths)
    for (const [id, entry] of tracked) {
      if (entry.repoId === signal.repoId && isRecipient(entry.normalizedPath)) {
        scheduleRefresh(id)
      }
    }
  }

  const onTerminalCommandFinished = (event: Event): void => {
    if (!isWindowVisible() || !(event instanceof CustomEvent)) {
      return
    }
    const detail: unknown = event.detail
    if (
      typeof detail === 'object' &&
      detail !== null &&
      'worktreeId' in detail &&
      typeof detail.worktreeId === 'string' &&
      tracked.has(detail.worktreeId)
    ) {
      scheduleRefresh(detail.worktreeId)
    }
  }

  const onVisibilityChange = (): void => {
    if (!isWindowVisible()) {
      return
    }
    for (const id of tracked.keys()) {
      scheduleRefresh(id)
    }
  }

  syncTracked()
  const stopStore = subscribeAppStoreKeys(TRACKED_STORE_KEYS, syncTracked)
  const unsubChanged = window.api?.worktrees?.onChanged?.(onRepoChanged)
  const unsubMetadata = window.api?.worktrees?.onGitStatusMetadataChanged?.(onMetadataChanged)
  window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onTerminalCommandFinished)
  document.addEventListener('visibilitychange', onVisibilityChange)

  return () => {
    disposed = true
    stopStore()
    unsubChanged?.()
    unsubMetadata?.()
    window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onTerminalCommandFinished)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    for (const timer of pendingTimers.values()) {
      clearTimeout(timer)
    }
    pendingTimers.clear()
    pendingFollowUp.clear()
    for (const controller of controllers.values()) {
      controller.abort()
    }
    controllers.clear()
  }
}

export function useSessionDirtyWorktreesGitStatus(enabled = true): void {
  useEffect(() => (enabled ? installSessionDirtyWorktreesGitStatus() : undefined), [enabled])
}
