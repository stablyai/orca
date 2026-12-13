import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { DetectedWorktree, Worktree } from '../../../../../shared/worktree/types'
import { findWorktreeById } from '../../github/refresh/worktree-refresh'
import type { AppState } from '../../types'
import { selectDetectedWorktreesByRepo } from '../../workspaces/catalog/workspace-record-fields'

export const MAX_AUTO_PIN_UNPINNED_SESSION_IDS = 500

export function isAutoPinWorktreeChatTabsEnabled(state: Pick<AppState, 'settings'>): boolean {
  return state.settings?.autoPinWorktreeChatTabs === true
}

function hasOrcaWorktreeCreationProvenance(worktree: Worktree): boolean {
  return Boolean(
    worktree.createdAt !== undefined ||
    worktree.createdWithAgent !== undefined ||
    worktree.cliProvenance !== undefined ||
    worktree.automationProvenance !== undefined ||
    worktree.pushTarget !== undefined ||
    worktree.sparseBaseRef !== undefined ||
    worktree.sparsePresetId !== undefined
  )
}

function resolveWorktreeOwnerHostId(
  worktree: Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'>,
  executionHostId?: ExecutionHostId
): ExecutionHostId | null {
  const explicit = normalizeExecutionHostId(executionHostId)
  if (explicit) {
    return explicit
  }
  const runtimeOwner = worktree.runtimeOwnerEnvironmentId?.trim()
  if (runtimeOwner) {
    return toRuntimeExecutionHostId(runtimeOwner)
  }
  return normalizeExecutionHostId(worktree.hostId)
}

function findDetectedWorktree(
  state: AppState,
  worktree: Worktree,
  executionHostId?: ExecutionHostId
): DetectedWorktree | undefined {
  const detected = selectDetectedWorktreesByRepo(state)?.[worktree.repoId]?.worktrees
  if (!detected?.length) {
    return undefined
  }
  const matches = detected.filter((candidate) => candidate.id === worktree.id)
  if (matches.length <= 1) {
    return matches[0]
  }
  const targetHostId = resolveWorktreeOwnerHostId(worktree, executionHostId)
  if (!targetHostId) {
    return undefined
  }
  const hostMatches = matches.filter(
    (candidate) => resolveWorktreeOwnerHostId(candidate) === targetHostId
  )
  return hostMatches.length === 1 ? hostMatches[0] : undefined
}

function findRepoForWorktree(
  state: AppState,
  worktree: Worktree,
  executionHostId?: ExecutionHostId
) {
  const matches = state.repos.filter((repo) => repo.id === worktree.repoId)
  if (matches.length <= 1) {
    return matches[0]
  }
  const targetHostId = resolveWorktreeOwnerHostId(worktree, executionHostId)
  if (!targetHostId) {
    return undefined
  }
  return matches.find((repo) => getRepoExecutionHostId(repo) === targetHostId)
}

/** True only for Orca-created linked git worktrees — never main checkouts, external worktrees, folder workspaces, or floating workspaces. */
export function isOrcaCreatedGitWorktree(
  state: AppState,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  if (!worktreeId || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return false
  }
  if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
    return false
  }
  const worktree = findWorktreeById(state, worktreeId, executionHostId)
  if (!worktree || worktree.isMainWorktree) {
    return false
  }
  const repo = findRepoForWorktree(state, worktree, executionHostId)
  if (repo && isFolderRepo(repo)) {
    return false
  }
  const detected = findDetectedWorktree(state, worktree, executionHostId)
  if (detected) {
    return (
      !detected.selectedCheckout &&
      !detected.isMainWorktree &&
      detected.ownership === 'orca-managed'
    )
  }
  return hasOrcaWorktreeCreationProvenance(worktree)
}

export function isEligibleWorktreeChatTab(
  state: AppState,
  tab: Pick<Tab, 'contentType' | 'worktreeId' | 'executionHostId'>
): boolean {
  return (
    tab.contentType === 'agent-session' &&
    isOrcaCreatedGitWorktree(state, tab.worktreeId, tab.executionHostId)
  )
}

export function isAutoPinnedWorktreeChatCloseProtected(
  state: AppState,
  tab: Pick<Tab, 'contentType' | 'worktreeId' | 'executionHostId' | 'isPinned'>
): boolean {
  return (
    isAutoPinWorktreeChatTabsEnabled(state) &&
    tab.isPinned === true &&
    isEligibleWorktreeChatTab(state, tab)
  )
}

function readAutoPinUnpinnedSessionIds(current: readonly string[] | undefined): readonly string[] {
  return Array.isArray(current) ? current : []
}

export function isWorktreeChatAutoPinExcluded(
  state: Pick<AppState, 'settings'>,
  sessionId: string
): boolean {
  return readAutoPinUnpinnedSessionIds(
    state.settings?.autoPinWorktreeChatUnpinnedSessionIds
  ).includes(sessionId)
}

/** Record an explicit manual unpin so auto-pinning does not re-pin this chat, bounded as an LRU list. */
export function withRecordedManualUnpin(
  current: readonly string[] | undefined,
  sessionId: string
): string[] | null {
  if (!sessionId) {
    return null
  }
  const list = readAutoPinUnpinnedSessionIds(current)
  if (list.at(-1) === sessionId) {
    return null
  }
  const deduped = list.filter((id) => id !== sessionId)
  deduped.push(sessionId)
  return deduped.length > MAX_AUTO_PIN_UNPINNED_SESSION_IDS
    ? deduped.slice(deduped.length - MAX_AUTO_PIN_UNPINNED_SESSION_IDS)
    : deduped
}

/** Clear a prior manual-unpin opt-out when the user explicitly re-pins the chat. */
export function withoutRecordedManualUnpin(
  current: readonly string[] | undefined,
  sessionId: string
): string[] | null {
  const list = readAutoPinUnpinnedSessionIds(current)
  if (!sessionId || !list.includes(sessionId)) {
    return null
  }
  return list.filter((id) => id !== sessionId)
}

/** Compute the updated opt-out list for an explicit user Pin/Unpin action, or null when unchanged. */
export function nextAutoPinUnpinnedSessionIdsForManualPinChange(
  state: AppState,
  tab: Pick<Tab, 'contentType' | 'worktreeId' | 'executionHostId' | 'entityId'>,
  nextIsPinned: boolean
): string[] | null {
  if (nextIsPinned) {
    if (tab.contentType !== 'agent-session') {
      return null
    }
    return withoutRecordedManualUnpin(
      state.settings?.autoPinWorktreeChatUnpinnedSessionIds,
      tab.entityId
    )
  }
  if (!isAutoPinWorktreeChatTabsEnabled(state) || !isEligibleWorktreeChatTab(state, tab)) {
    return null
  }
  return withRecordedManualUnpin(
    state.settings?.autoPinWorktreeChatUnpinnedSessionIds,
    tab.entityId
  )
}
