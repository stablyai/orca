// Apply many chat-tab opens/closes to a partition inside one durable mutation.
// For multi-step main-owned batches, each step runs on its tied slice and merges into a
// once-cloned working session + live refs index so work stays O(K + N) instead of O(K * N).

import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { workspaceMembership } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { cachedSessionRefsForSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { workspaceWithHeldEmptyGroups } from '../../../../shared/workspace-layout/tab-groups/held-empty-groups'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import {
  isLoneChooser,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import {
  applyFullStepToFastBatch,
  asWorkingSession,
  commitSliceResultToFastBatch,
  createFastBatchState,
  finalizeWorkingSession,
  pickViewsForKeys,
  resolveCommandSlice,
  resolveFastBatchKeys,
  snapshotWorkingSession,
  type FastBatchState
} from './chat-tab-batch-working-slice'
import {
  loadPaneCommandLayout,
  loadPaneCommandSliceWithRefs,
  type PaneCommandIds
} from './pane-admission-slice-load'
import { isReplayingFullSlicedOracle } from './sliced-command-load-oracle'
import { applyCommandToSession, type PaneLayoutChange } from './terminal-pane-admission'

export type BatchedChatTabCommand =
  | (CommandOf<'openAgentSessionTab'> & { tabId: string })
  | (CommandOf<'closeTabs'> & { tabIds: [string] })

export type BatchedChatTabRefusal = {
  worktreeId: string
  type: BatchedChatTabCommand['type']
  code: LayoutRefusalCode
}

export type BatchedChatTabStep = {
  worktreeId: string
  /** Initial tab/group ids this step may reference so slice loading ties any colliding workspace. */
  initialIds: PaneCommandIds
  /** Compute the next command against the workspace's live layout, or null when nothing needs changing. */
  nextCommand: (
    workspace: WorkspaceLayout | undefined,
    activeGroupId: string | undefined,
    session: WorkspaceSessionState
  ) => BatchedChatTabCommand | null
  /** Re-verify a close target still matches the intended session before removing it. */
  admitClose?: (
    session: WorkspaceSessionState,
    command: CommandOf<'closeTabs'> & { tabIds: [string] }
  ) => boolean
  /** Owner-window placement visibility for ungrouped opens in a split workspace. */
  visibilityFor?: (command: BatchedChatTabCommand) => LayoutClientVisibility | undefined
  /** Re-evaluate once after a closeTabs step (used when replacing a reopened chat tab id). */
  reopenAfterClose?: boolean
}

/**
 * Apply a batch of chat-tab changes to one partition step-by-step through `applyCommandToSession`
 * so the final session matches sequential `applyLayoutCommand` exactly while committing once.
 */
export function applyChatTabBatchToSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  steps: readonly BatchedChatTabStep[],
  views?: PartitionHeldLayout
): PaneLayoutChange<BatchedChatTabRefusal[]> {
  const testing = import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
  const forceFullLoad = testing && isReplayingFullSlicedOracle()
  const initialCached =
    !forceFullLoad && steps.length > 1 ? cachedSessionRefsForSession(session, hostId) : null

  let fast: FastBatchState | null = initialCached
    ? createFastBatchState(session, views, initialCached.refs, hostId)
    : null
  let currentSession = session
  let currentViews = views
  const refused: BatchedChatTabRefusal[] = []
  const writtenWorkspaces = new Set<string>()
  const context = nameBasedLoadContext()

  const dropFastMode = (
    fallbackSession: WorkspaceSessionState,
    fallbackViews: PartitionHeldLayout | undefined
  ): void => {
    currentSession = fallbackSession
    currentViews = fallbackViews
    fast = null
  }

  for (const step of steps) {
    for (let pass = 0; pass < 2; pass++) {
      const initialSlice =
        fast && !isLoneChooser(fast.workingViews?.[step.worktreeId])
          ? loadPaneCommandSliceWithRefs(
              hostId,
              asWorkingSession(fast),
              step.initialIds,
              fast.batchRefs,
              () => resolveFastBatchKeys(fast!),
              context
            )
          : null

      const liveSession = fast
        ? initialSlice
          ? asWorkingSession(fast)
          : snapshotWorkingSession(fast)
        : currentSession

      const loaded = initialSlice
        ? initialSlice.loaded
        : forceFullLoad
          ? loadWorkspaceLayoutWithoutReport(hostId, liveSession, context)
          : loadPaneCommandLayout(hostId, liveSession, step.initialIds).loaded

      const held = fast ? fast.workingViews : currentViews
      const command = step.nextCommand(
        workspaceWithHeldEmptyGroups(
          loaded.layout.workspaces[step.worktreeId],
          step.worktreeId,
          held?.[step.worktreeId]?.emptyGroups
        ),
        loaded.desktopView.activeGroupIdByWorktree?.[step.worktreeId],
        liveSession
      )
      if (!command) {
        break
      }
      if (
        command.type === 'closeTabs' &&
        step.admitClose &&
        !step.admitClose(liveSession, command)
      ) {
        refused.push({ worktreeId: step.worktreeId, type: command.type, code: 'tab_not_found' })
        break
      }

      const visibility = step.visibilityFor?.(command)
      const options = visibility ? { visibility } : undefined
      const sliced =
        fast && initialSlice
          ? resolveCommandSlice(
              hostId,
              fast,
              liveSession,
              command,
              step.worktreeId,
              initialSlice,
              context
            )
          : null

      if (fast && sliced) {
        const { sliceSession, sliceKeys } = sliced
        const prevMembership = new Map<string, number>()
        for (const key of sliceKeys) {
          prevMembership.set(key, workspaceMembership(liveSession, key))
        }
        const applied = applyCommandToSession(
          hostId,
          sliceSession,
          command,
          pickViewsForKeys(fast.workingViews, sliceKeys),
          options
        )
        if (!applied.value.ok) {
          refused.push({
            worktreeId: step.worktreeId,
            type: command.type,
            code: applied.value.code
          })
          break
        }
        if (
          !commitSliceResultToFastBatch(
            fast,
            sliceSession,
            sliceKeys,
            prevMembership,
            applied.session,
            applied.views,
            applied.workspaces,
            step.worktreeId,
            writtenWorkspaces
          )
        ) {
          const materialized = finalizeWorkingSession(
            fast.working,
            fast.emptiedFields,
            fast.clonedMaps
          )
          dropFastMode(materialized, fast.viewsChanged ? fast.workingViews : views)
        }
      } else if (fast) {
        // Per-step fallback: apply only this step on a detached snapshot without discarding prior work.
        const fullBefore = initialSlice ? snapshotWorkingSession(fast) : liveSession
        const applied = applyCommandToSession(
          hostId,
          fullBefore,
          command,
          fast.workingViews,
          options
        )
        if (!applied.value.ok) {
          refused.push({
            worktreeId: step.worktreeId,
            type: command.type,
            code: applied.value.code
          })
          break
        }
        if (applied.views !== undefined) {
          fast.workingViews = { ...applied.views }
          fast.viewsChanged = true
        }
        if (
          applied.session &&
          !applyFullStepToFastBatch(
            fast,
            applied.session,
            applied.workspaces ?? [step.worktreeId],
            writtenWorkspaces,
            applied.workspaces
          )
        ) {
          dropFastMode(applied.session, fast.viewsChanged ? fast.workingViews : views)
        }
      } else {
        const applied = applyCommandToSession(
          hostId,
          currentSession,
          command,
          currentViews,
          options
        )
        if (!applied.value.ok) {
          refused.push({
            worktreeId: step.worktreeId,
            type: command.type,
            code: applied.value.code
          })
          break
        }
        if (applied.session) {
          currentSession = applied.session
          for (const key of applied.workspaces ?? [step.worktreeId]) {
            writtenWorkspaces.add(key)
          }
        }
        if (applied.views !== undefined) {
          currentViews = applied.views
        }
      }

      if (!step.reopenAfterClose || command.type !== 'closeTabs') {
        break
      }
    }
  }

  if (fast) {
    if (!fast.mutated && !fast.viewsChanged) {
      return { value: refused, session: null, workspaces: new Set() }
    }
    const finalSession = fast.mutated
      ? finalizeWorkingSession(fast.working, fast.emptiedFields, fast.clonedMaps)
      : null
    if (finalSession && !fast.usedFullStep) {
      noteSlicedSessionPatch(session, finalSession, [...fast.touchedSliceKeys])
    }
    return {
      value: refused,
      session: finalSession,
      workspaces: writtenWorkspaces,
      ...(fast.viewsChanged && fast.workingViews ? { views: fast.workingViews } : {})
    }
  }

  if (currentSession === session && currentViews === views) {
    return { value: refused, session: null, workspaces: new Set() }
  }
  return {
    value: refused,
    session: currentSession === session ? null : currentSession,
    workspaces: writtenWorkspaces,
    ...(currentViews !== views ? { views: currentViews } : {})
  }
}
