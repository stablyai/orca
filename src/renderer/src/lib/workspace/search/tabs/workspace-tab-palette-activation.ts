import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { activateWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorkspace } from '../../activation/worktree-activation'
import { activateStructuredAgentSessionTab } from '../../../agent-session/structured-agent-session-tab-activation'
import { clearClientHostedBrowserRowSelection } from '../../../../runtime/browser/client-hosting/client-hosted-browser-row-state'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  findAmbiguousWorktreeIds,
  getPaletteOwnershipWorktreeIds,
  hasOpenFileExecutionHostEvidence,
  isOpenFileOwnedByWorktree,
  isUnifiedTabOwnedByWorktree
} from '../../ownership/unified-tab-host-ownership'
import type { WorkspaceTabPaletteSearchResult } from './workspace-tab-palette-results'

export type WorkspaceTabPaletteActivationFailure =
  | 'missing-worktree'
  | 'missing-group'
  | 'missing-tab'
  | 'missing-file'

export type WorkspaceTabPaletteActivationResult =
  | { status: 'activated' }
  | { status: 'blocked' }
  | { status: 'failed'; reason: WorkspaceTabPaletteActivationFailure }

// Why: callers outside Cmd+J hold only the identifiers, not a full search result.
export type WorkspaceTabPaletteActivationTarget = Pick<
  WorkspaceTabPaletteSearchResult,
  'contentType' | 'entityId' | 'groupId' | 'tabId' | 'worktreeId'
> & { executionHostId?: ExecutionHostId }

type WorkspaceTabPaletteActivationState = Pick<
  AppState,
  | 'activateTab'
  | 'focusGroup'
  | 'folderWorkspaces'
  | 'getKnownWorktreeById'
  | 'groupsByWorktree'
  | 'openFiles'
  | 'setActiveFile'
  | 'setActiveTab'
  | 'setActiveTabType'
  | 'terminalLayoutsByTabId'
  | 'unifiedTabsByWorktree'
  | 'worktreesByRepo'
>

function validateTarget(
  state: WorkspaceTabPaletteActivationState,
  result: WorkspaceTabPaletteActivationTarget
): WorkspaceTabPaletteActivationFailure | null {
  const ambiguousWorktreeIds = findAmbiguousWorktreeIds(getPaletteOwnershipWorktreeIds(state))
  if (!result.executionHostId && ambiguousWorktreeIds.has(result.worktreeId)) {
    return 'missing-worktree'
  }
  const worktree = state.getKnownWorktreeById(result.worktreeId, result.executionHostId)
  if (!worktree) {
    return 'missing-worktree'
  }
  const group = (state.groupsByWorktree[result.worktreeId] ?? []).find(
    (candidate) => candidate.id === result.groupId
  )
  if (!group) {
    return 'missing-group'
  }
  const tabs = (state.unifiedTabsByWorktree[result.worktreeId] ?? []).filter(
    (candidate) => candidate.id === result.tabId
  )
  const tab = tabs.find(
    (candidate) =>
      candidate.entityId === result.entityId &&
      candidate.groupId === result.groupId &&
      candidate.worktreeId === result.worktreeId &&
      candidate.contentType === result.contentType &&
      isUnifiedTabOwnedByWorktree(candidate, worktree, ambiguousWorktreeIds)
  )
  if (tabs.length !== 1 || !tab) {
    return 'missing-tab'
  }
  if (isEditorTabContentType(result.contentType)) {
    const files = state.openFiles.filter((file) => file.id === result.entityId)
    if (files.length !== 1 || files[0].worktreeId !== result.worktreeId) {
      return 'missing-file'
    }
    const file = files[0]
    // A hostless file falls back to local ownership, which only decides the match when IDs collide.
    const requiresOwnershipCheck =
      hasOpenFileExecutionHostEvidence(file) || ambiguousWorktreeIds.has(worktree.id)
    if (requiresOwnershipCheck && !isOpenFileOwnedByWorktree(file, worktree)) {
      return 'missing-file'
    }
  }
  return null
}

export function activateWorkspaceTabPaletteResult(
  result: WorkspaceTabPaletteActivationTarget,
  options?: {
    existingTabOnly: true
    stillLive: () => boolean
    authorizeFocus?: () => Promise<boolean>
  }
): WorkspaceTabPaletteActivationResult {
  const initialState = useAppStore.getState()
  const initialFailure = validateTarget(initialState, result)
  if (initialFailure) {
    return { status: 'failed', reason: initialFailure }
  }

  const executionHostId =
    result.executionHostId ?? initialState.getKnownWorktreeById(result.worktreeId)?.hostId
  const activated = options?.existingTabOnly
    ? activateAndRevealWorkspace(result.worktreeId, {
        executionHostId,
        existingTabOnly: true,
        fromOwnerRouting: true
      })
    : executionHostId
      ? activateAndRevealWorkspace(result.worktreeId, { executionHostId })
      : activateAndRevealWorkspace(result.worktreeId)
  if (!activated) {
    return { status: 'blocked' }
  }

  const state = useAppStore.getState()
  const finalFailure = validateTarget(state, result)
  if (finalFailure) {
    return { status: 'failed', reason: finalFailure }
  }

  if (options && !options.stillLive()) {
    return { status: 'blocked' }
  }
  if (result.contentType === 'agent-session') {
    // Same path as clicking the chat's tab: drops a paired-device placeholder over it, focuses the
    // composer and tells the chat's host.
    clearClientHostedBrowserRowSelection()
    return activateStructuredAgentSessionTab({ worktreeId: result.worktreeId, tabId: result.tabId })
      ? { status: 'activated' }
      : { status: 'failed', reason: 'missing-tab' }
  }

  const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, result.worktreeId)
  state.focusGroup(result.worktreeId, result.groupId)
  state.activateTab(result.tabId, { worktreeId: result.worktreeId })

  if (result.contentType === 'terminal') {
    // Why: the palette already took focus, so a tab-wide focus or host activation picks the first split pane.
    const activeLeafId = state.terminalLayoutsByTabId[result.entityId]?.activeLeafId ?? null
    if (!options?.existingTabOnly && isWebRuntimeSessionActive(runtimeEnvironmentId)) {
      void activateWebRuntimeSessionTab({
        worktreeId: result.worktreeId,
        tabId: result.entityId,
        environmentId: runtimeEnvironmentId,
        leafId: activeLeafId
      })
    }
    state.setActiveTab(result.entityId)
    state.setActiveTabType('terminal', result.worktreeId)
    focusTerminalTabSurface(
      result.entityId,
      activeLeafId,
      options && {
        authorizeFocus: options.authorizeFocus,
        shouldFocus: () => {
          const current = useAppStore.getState()
          return (
            current.activeWorktreeId === result.worktreeId &&
            current.activeTabId === result.entityId &&
            current.activeView === 'terminal' &&
            current.activeTabType === 'terminal' &&
            (current.terminalLayoutsByTabId[result.entityId]?.activeLeafId ?? null) ===
              activeLeafId &&
            options.stillLive()
          )
        }
      }
    )
    return { status: 'activated' }
  }

  state.setActiveFile(result.entityId)
  // setActiveFile may pick an editor tab for the same entity instead of this diff.
  state.activateTab(result.tabId, { worktreeId: result.worktreeId })
  state.setActiveTabType('editor', result.worktreeId)
  return { status: 'activated' }
}
