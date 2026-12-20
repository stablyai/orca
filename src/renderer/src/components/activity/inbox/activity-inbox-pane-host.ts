// Host-qualified pane and worktree lookup for the Activity rail dot so twin worktrees
// sharing the same id on different hosts resolve to each pane's own host.
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { Bot } from '../../../../../shared/bot-types'
import { botSidebarHostShown } from '../../../../../shared/bots/bot-sidebar-host-filter'
import {
  getConnectionExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { botOfWorkspace } from './activity-inbox-bot-workspace'
import type { ResolvedActivityInboxHostScope } from './activity-inbox-host-filter'

function resolveUnifiedTabExecutionHostId(
  state: AppState,
  worktreeId: string,
  tabId: string
): ExecutionHostId | undefined {
  let matched: ExecutionHostId | undefined
  for (const tab of state.unifiedTabsByWorktree?.[worktreeId] ?? []) {
    if (
      (tab.contentType !== 'terminal' && tab.contentType !== 'agent-session') ||
      !tab.executionHostId
    ) {
      continue
    }
    const contextTabId = tab.contentType === 'terminal' ? tab.entityId : tab.id
    if (contextTabId !== tabId) {
      continue
    }
    if (matched !== undefined && matched !== tab.executionHostId) {
      return undefined
    }
    matched = tab.executionHostId
  }
  return matched
}

function collectCandidatePtyIds(
  state: AppState,
  worktreeId: string,
  tabId: string,
  rowPtyId: string | null | undefined,
  ptyId?: string | null
): string[] {
  const candidates: string[] = []
  const push = (value: string | null | undefined): void => {
    if (value) {
      candidates.push(value)
    }
  }
  push(ptyId)
  push(rowPtyId)
  push(state.tabsByWorktree?.[worktreeId]?.find((tab) => tab.id === tabId)?.ptyId)
  for (const id of state.ptyIdsByTabId?.[tabId] ?? []) {
    push(id)
  }
  return candidates
}

/** Resolves a pane's execution host using the same precedence as `resolveActivityExecutionHostId`. */
export function resolveActivityPaneExecutionHostId(
  state: AppState,
  worktreeId: string,
  paneKey: string,
  entry?: Pick<AgentStatusEntry, 'connectionId'>,
  ptyId?: string | null
): ExecutionHostId | undefined {
  const rowTab = state.agentStatusByPaneKey?.projection?.row?.(paneKey)?.tab
  const tabId =
    rowTab?.id ??
    parsePaneKey(paneKey)?.tabId ??
    parseLegacyNumericPaneKey(paneKey)?.tabId ??
    paneKey
  const tabHostId = resolveUnifiedTabExecutionHostId(state, worktreeId, tabId)
  if (tabHostId) {
    return tabHostId
  }
  const candidatePtyIds = collectCandidatePtyIds(state, worktreeId, tabId, rowTab?.ptyId, ptyId)
  for (const candidate of candidatePtyIds) {
    const runtimeEnvironmentId = getRemoteRuntimePtyEnvironmentId(candidate)
    if (runtimeEnvironmentId) {
      return toRuntimeExecutionHostId(runtimeEnvironmentId)
    }
  }
  if (entry?.connectionId !== undefined) {
    return getConnectionExecutionHostId(entry.connectionId)
  }
  for (const candidate of candidatePtyIds) {
    const sshConnectionId = parseAppSshPtyId(candidate)?.connectionId
    if (sshConnectionId) {
      return toSshExecutionHostId(sshConnectionId)
    }
  }
  return undefined
}

/** Host-visibility check for the rail dot's pane scan, matching `isActivityInboxEntryHostVisible`. */
export function isActivityInboxWorktreeIdHostVisible(
  state: AppState,
  bots: readonly Bot[],
  worktreeId: string,
  scope: ResolvedActivityInboxHostScope,
  paneKey?: string,
  entry?: Pick<AgentStatusEntry, 'connectionId'>,
  ptyId?: string | null
): boolean {
  if (scope.botsVisibleHostIds === null && scope.visibleWorkspaceHostIdSet === null) {
    return true
  }
  const executionHostId =
    paneKey !== undefined
      ? resolveActivityPaneExecutionHostId(state, worktreeId, paneKey, entry, ptyId)
      : undefined
  const worktree = state.getKnownWorktreeById(worktreeId, executionHostId)
  const bot =
    worktree !== undefined
      ? botOfWorkspace(state, bots, worktree)
      : findBotByWorkspace(bots, worktreeId, executionHostId)
  if (bot !== null) {
    return botSidebarHostShown(bot.hostId, scope.botsVisibleHostIds, scope.isSharedBotHost)
  }
  if (scope.visibleWorkspaceHostIdSet === null) {
    return true
  }
  const repoHostId =
    executionHostId ??
    (worktree?.runtimeOwnerEnvironmentId
      ? toRuntimeExecutionHostId(worktree.runtimeOwnerEnvironmentId)
      : undefined)
  const repo = worktree
    ? ((repoHostId
        ? findIndexedRepoOwnerForHost(state.repos, worktree.repoId, repoHostId)
        : null) ?? getIndexedRepoMap(state.repos).get(worktree.repoId))
    : undefined
  const hostId = worktree
    ? getWorktreeExecutionHostId(worktree, repo)
    : (executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  return scope.visibleWorkspaceHostIdSet.has(hostId)
}
