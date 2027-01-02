// Apply many chat-tab opens/closes to a partition inside one durable mutation.
// For multi-step main-owned batches, each step runs on its tied slice and merges into a
// once-cloned working session + live refs index so work stays O(K + N) instead of O(K * N).

import type { LayoutClientVisibility } from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutRefusalCode
} from '#shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'
import { cachedSessionRefsForSession } from '#shared/workspace-layout/persistence/workspace-layout-load-ties'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { noteSlicedSessionPatch } from '#shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { PartitionHeldLayout } from '../../loading-store/workspace-sessions/held-layouts'
import {
  applyChatTabStep,
  loadChatTabStep,
  type ChatTabBatchInput,
  type ChatTabBatchState
} from './chat-tab-batch-step'
import { createFastBatchState, finalizeWorkingSession } from './chat-tab-batch-working-slice'
import type { PaneCommandIds } from './pane-admission-slice-load'
import { isReplayingFullSlicedOracle } from './sliced-command-load-oracle'
import type { PaneLayoutChange } from './terminal-pane-admission'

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
  equalizeGroupSplits: boolean,
  views?: PartitionHeldLayout
): PaneLayoutChange<BatchedChatTabRefusal[]> {
  const testing = import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
  const input: ChatTabBatchInput = {
    hostId,
    session,
    views,
    context: nameBasedLoadContext(),
    forceFullLoad: testing && isReplayingFullSlicedOracle(),
    writtenWorkspaces: new Set()
  }
  let state = startChatTabBatch(input, steps.length)
  const refused: BatchedChatTabRefusal[] = []

  for (const step of steps) {
    const { worktreeId } = step
    for (let pass = 0; pass < 2; pass++) {
      const read = loadChatTabStep(input, state, step)
      const command = step.nextCommand(
        read.loaded.layout.workspaces[worktreeId],
        read.loaded.desktopView.activeGroupIdByWorktree?.[worktreeId],
        read.session
      )
      if (!command) {
        break
      }
      if (
        command.type === 'closeTabs' &&
        step.admitClose &&
        !step.admitClose(read.session, command)
      ) {
        refused.push({ worktreeId, type: command.type, code: 'tab_not_found' })
        break
      }
      const visibility = step.visibilityFor?.(command)
      const options = { equalizeGroupSplits, ...(visibility ? { visibility } : {}) }
      const applied = applyChatTabStep(input, state, read, { worktreeId, command, options })
      if (!applied.ok) {
        refused.push({ worktreeId, type: command.type, code: applied.code })
        break
      }
      state = applied.state
      if (!step.reopenAfterClose || command.type !== 'closeTabs') {
        break
      }
    }
  }
  return finishChatTabBatch(input, state, refused)
}

function startChatTabBatch(input: ChatTabBatchInput, stepCount: number): ChatTabBatchState {
  const { hostId, session, views } = input
  const cached =
    !input.forceFullLoad && stepCount > 1 ? cachedSessionRefsForSession(session, hostId) : null
  return cached
    ? { kind: 'working-copy', fast: createFastBatchState(session, views, cached.refs, hostId) }
    : { kind: 'plain', session, views }
}

function finishChatTabBatch(
  { session, views, writtenWorkspaces }: ChatTabBatchInput,
  state: ChatTabBatchState,
  refused: BatchedChatTabRefusal[]
): PaneLayoutChange<BatchedChatTabRefusal[]> {
  if (state.kind === 'plain') {
    if (state.session === session && state.views === views) {
      return { value: refused, session: null, workspaces: new Set() }
    }
    return {
      value: refused,
      session: state.session === session ? null : state.session,
      workspaces: writtenWorkspaces,
      ...(state.views !== views ? { views: state.views } : {})
    }
  }
  const { fast } = state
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
