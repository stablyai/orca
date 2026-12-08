// Apply many chat-tab opens/closes to a partition inside one durable mutation.
// For multi-step main-owned batches, each step runs on its tied slice and merges into a
// once-cloned working session + live refs index so work stays O(K + N) instead of O(K * N).

import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { workspaceMembership } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import {
  cachedSessionRefsForSession,
  loadTiedSlice,
  memoizedWorkspaceRefs,
  tieWorkspacesWithRefs
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  noteSlicedSessionPatch,
  type SessionRefsIndex
} from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type {
  PartitionHeldLayout,
  WorkspaceHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import {
  chatCommandSliceIds,
  cloneSessionRefsIndex,
  finalizeWorkingSession,
  hasLoneChooser,
  mergeSliceDeltaIntoWorking,
  pickViewsForKeys
} from './chat-tab-batch-working-slice'
import {
  commandRefs,
  loadPaneCommandLayout,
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

function applyBatchFast(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  steps: readonly BatchedChatTabStep[],
  views: PartitionHeldLayout | undefined,
  initialRefs: SessionRefsIndex
): PaneLayoutChange<BatchedChatTabRefusal[]> | null {
  const batchRefs = cloneSessionRefsIndex(initialRefs)
  const working: Record<string, unknown> = { ...session }
  const clonedMaps = new Set<string>()
  const emptiedFields = new Set<string>()
  const workingViews: Record<string, WorkspaceHeldLayout> | undefined = views
    ? { ...views }
    : undefined
  let viewsChanged = false
  let mutated = false
  const refused: BatchedChatTabRefusal[] = []
  const writtenWorkspaces = new Set<string>()
  const context = nameBasedLoadContext()
  const workingSession = (): WorkspaceSessionState =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: live view of working session maps during the batch.
    working as unknown as WorkspaceSessionState

  for (const step of steps) {
    for (let pass = 0; pass < 2; pass++) {
      const liveSession = workingSession()
      if (hasLoneChooser(workingViews, step.worktreeId)) {
        return null
      }
      const resolveKeys = () => workspaceKeys(liveSession)
      const initialTied = tieWorkspacesWithRefs(
        batchRefs,
        resolveKeys,
        [step.worktreeId],
        commandRefs(liveSession, step.initialIds)
      )
      if (!initialTied) {
        return null
      }
      const initialSlice = loadTiedSlice(hostId, liveSession, initialTied, context)
      if (!initialSlice) {
        return null
      }
      const command = step.nextCommand(
        initialSlice.loaded.layout.workspaces[step.worktreeId],
        initialSlice.loaded.desktopView.activeGroupIdByWorktree?.[step.worktreeId],
        liveSession
      )
      if (!command) {
        break
      }
      if (command.type === 'closeTabs' && command.recordClose) {
        return null
      }
      if (
        command.type === 'closeTabs' &&
        step.admitClose &&
        !step.admitClose(liveSession, command)
      ) {
        refused.push({ worktreeId: step.worktreeId, type: command.type, code: 'tab_not_found' })
        break
      }
      const cmdTied = tieWorkspacesWithRefs(
        batchRefs,
        resolveKeys,
        [command.workspace],
        commandRefs(liveSession, chatCommandSliceIds(command))
      )
      if (!cmdTied) {
        return null
      }
      let sliceKeys = new Set<string>([...initialTied.tied, step.worktreeId])
      let sliceSession = initialSlice.slice
      const needsReslice =
        cmdTied.tied.size > initialTied.tied.size ||
        [...cmdTied.tied].some((key) => !initialTied.tied.has(key))
      if (needsReslice) {
        const union = loadTiedSlice(hostId, liveSession, cmdTied, context)
        if (!union) {
          return null
        }
        sliceSession = union.slice
        sliceKeys = new Set<string>([...cmdTied.tied, command.workspace])
      }
      const visibility = step.visibilityFor?.(command)
      const applied = applyCommandToSession(
        hostId,
        sliceSession,
        command,
        pickViewsForKeys(workingViews, sliceKeys),
        visibility ? { visibility } : undefined
      )
      if (!applied.value.ok) {
        refused.push({ worktreeId: step.worktreeId, type: command.type, code: applied.value.code })
        break
      }
      if (applied.session) {
        mergeSliceDeltaIntoWorking(
          working,
          clonedMaps,
          emptiedFields,
          sliceSession,
          applied.session
        )
        mutated = true
        const updatedSession = workingSession()
        for (const key of sliceKeys) {
          if (workspaceMembership(updatedSession, key) === 0) {
            batchRefs.delete(key)
          } else {
            const nextRefs = memoizedWorkspaceRefs(updatedSession, key)
            if (!nextRefs) {
              return null
            }
            batchRefs.set(key, nextRefs)
          }
        }
        for (const key of applied.workspaces ?? [step.worktreeId]) {
          writtenWorkspaces.add(key)
        }
      }
      if (workingViews && applied.views !== undefined) {
        for (const key of sliceKeys) {
          if (Object.hasOwn(applied.views, key)) {
            workingViews[key] = applied.views[key]!
          } else {
            delete workingViews[key]
          }
        }
        viewsChanged = true
      }
      if (!step.reopenAfterClose || command.type !== 'closeTabs') {
        break
      }
    }
  }

  if (!mutated && !viewsChanged) {
    return { value: refused, session: null, workspaces: new Set() }
  }
  const finalSession = mutated ? finalizeWorkingSession(working, emptiedFields) : null
  if (finalSession) {
    noteSlicedSessionPatch(session, finalSession, [...writtenWorkspaces])
  }
  return {
    value: refused,
    session: finalSession,
    workspaces: writtenWorkspaces,
    ...(viewsChanged && workingViews ? { views: workingViews } : {})
  }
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
  const forceFullLoad = !ORCA_LAYOUT_OWNER_IS_MAIN || (testing && isReplayingFullSlicedOracle())

  if (!forceFullLoad && steps.length > 1) {
    const cached = cachedSessionRefsForSession(session)
    if (cached) {
      const fast = applyBatchFast(hostId, session, steps, views, cached.refs)
      if (fast) {
        return fast
      }
    }
  }

  let currentSession = session
  let currentViews = views
  const refused: BatchedChatTabRefusal[] = []
  const writtenWorkspaces = new Set<string>()

  for (const step of steps) {
    for (let pass = 0; pass < 2; pass++) {
      const loaded = forceFullLoad
        ? loadWorkspaceLayoutWithoutReport(hostId, currentSession, nameBasedLoadContext())
        : loadPaneCommandLayout(hostId, currentSession, step.initialIds).loaded
      const command = step.nextCommand(
        loaded.layout.workspaces[step.worktreeId],
        loaded.desktopView.activeGroupIdByWorktree?.[step.worktreeId],
        currentSession
      )
      if (!command) {
        break
      }
      if (
        command.type === 'closeTabs' &&
        step.admitClose &&
        !step.admitClose(currentSession, command)
      ) {
        refused.push({ worktreeId: step.worktreeId, type: command.type, code: 'tab_not_found' })
        break
      }
      const visibility = step.visibilityFor?.(command)
      const applied = applyCommandToSession(
        hostId,
        currentSession,
        command,
        currentViews,
        visibility ? { visibility } : undefined
      )
      if (!applied.value.ok) {
        refused.push({ worktreeId: step.worktreeId, type: command.type, code: applied.value.code })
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
      if (!step.reopenAfterClose || command.type !== 'closeTabs') {
        break
      }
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
