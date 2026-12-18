import { useEffect } from 'react'
import { sanitizeDesktopWorkspaceSpaceAnalysis } from '@/store/slices/workspace-cleanup/workspace-space-scope'
import { useAppStore } from '@/store/index'
import {
  beginWorkspaceNavigation,
  navigateWithActivation
} from '@/lib/workspace/activation/deferred-workspace-navigation'
import { workspaceRevealTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import {
  pickSpaceWindowState,
  spaceWindowStateChanged,
  toSpaceWindowMessage,
  type SpaceWindowState
} from './space-window-state'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSpaceChange } from '../../../../shared/workspace-disk-space/workspace-space-change'

async function revealWorkspaceSpaceChangeLazy(
  worktreeId: string,
  target: ReturnType<typeof workspaceRevealTarget>,
  change: WorkspaceSpaceChange
): Promise<void> {
  const isCurrent = beginWorkspaceNavigation(target.isLive)
  const { revealWorkspaceSpaceChange } =
    await import('../status-bar/workspace-storage/table/workspace-space-open-change')
  if (isCurrent()) {
    await revealWorkspaceSpaceChange(worktreeId, target.executionHostId, change, 'owner', isCurrent)
  }
}

async function refreshLinkedIssueForWorktreeLazy(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined
): Promise<void> {
  const { refreshLinkedIssueForWorktree } =
    await import('../status-bar/workspace-storage/decisions/workspace-space-issue-freshness')
  refreshLinkedIssueForWorktree(worktreeId, executionHostId)
}

export function SpaceWindowStatePublisher(): null {
  useEffect(() => {
    const api = window.api.workspaceSpace
    if (!api.publishWindowState || !api.onWindowStateRequested) {
      return
    }
    const publishWindowState = api.publishWindowState
    let windowOpen = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let offStore: (() => void) | null = null
    let lastPublishedDrafts: SpaceWindowState['editorDrafts'] | null = null
    const publish = (includeDrafts = false): void => {
      if (timer !== null) {
        clearTimeout(timer)
      }
      timer = null
      if (windowOpen) {
        const state = pickSpaceWindowState(useAppStore.getState())
        const { editorDrafts, ...withoutDrafts } = state
        const update = includeDrafts || editorDrafts !== lastPublishedDrafts ? state : withoutDrafts
        lastPublishedDrafts = editorDrafts
        void publishWindowState(toSpaceWindowMessage(update)).catch((error: unknown) => {
          lastPublishedDrafts = null
          console.error('[workspace-space] Failed to publish Space window state', error)
        })
      }
    }
    const queuePublish = (): void => {
      if (windowOpen && timer === null) {
        timer = setTimeout(publish, 100)
      }
    }
    const offRequest = api.onWindowStateRequested(() => {
      windowOpen = true
      if (offStore == null) {
        offStore = useAppStore.subscribe((next, previous) => {
          if (spaceWindowStateChanged(previous, next)) {
            queuePublish()
          }
        })
      }
      publish(true)
    })
    const offClose = api.onWindowClosed?.(() => {
      windowOpen = false
      lastPublishedDrafts = null
      offStore?.()
      offStore = null
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    })
    const controller = new AbortController()
    const offReveal = api.onRevealWorktree?.((worktreeId, executionHostId, change) => {
      const target = workspaceRevealTarget(
        useAppStore.getState,
        { worktreeId, executionHostId },
        controller.signal
      )
      if (change) {
        void revealWorkspaceSpaceChangeLazy(worktreeId, target, change)
        return
      }
      navigateWithActivation(({ activateAndRevealWorktree }) => {
        activateAndRevealWorktree(worktreeId, {
          navigationIntent: 'user-open',
          executionHostId: target.executionHostId
        })
      }, target.isLive)
    })
    const offRefresh = api.onWorktreeRefreshRequested?.(() => {
      void useAppStore.getState().fetchAllWorktrees()
    })
    const offIssueRefresh = api.onIssueRefreshRequested?.((worktreeId, executionHostId) => {
      void refreshLinkedIssueForWorktreeLazy(worktreeId, executionHostId)
    })
    const offAnalysis = api.onWindowAnalysis?.((analysis) => {
      if (typeof analysis.scannedAt === 'number') {
        const sanitized = sanitizeDesktopWorkspaceSpaceAnalysis(analysis, useAppStore.getState())
        if (sanitized) {
          useAppStore.setState({ workspaceSpaceAnalysis: sanitized })
        }
      }
    })
    return () => {
      controller.abort()
      if (timer !== null) {
        clearTimeout(timer)
      }
      offStore?.()
      offRequest()
      offClose?.()
      offReveal?.()
      offRefresh?.()
      offIssueRefresh?.()
      offAnalysis?.()
    }
  }, [])
  return null
}
