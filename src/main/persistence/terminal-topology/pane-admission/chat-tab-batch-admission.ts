// Apply many chat-tab opens/closes to a partition inside one durable mutation using applyCommandToSession.

import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { PartitionHeldLayout } from '../../loading-store/workspace-sessions/held-layouts'
import { loadPaneCommandLayout, type PaneCommandIds } from './pane-admission-slice-load'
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
  let currentSession = session
  let currentViews = views
  const refused: BatchedChatTabRefusal[] = []
  const writtenWorkspaces = new Set<string>()
  const testing = import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
  const forceFullLoad = !ORCA_LAYOUT_OWNER_IS_MAIN || (testing && isReplayingFullSlicedOracle())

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
