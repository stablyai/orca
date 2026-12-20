import type { AppState } from '@/store/types'
import type { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { findIndexedDetectedWorktrees } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  getConnectionExecutionHostId,
  getWorktreeExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { Worktree } from '../../../../../shared/worktree/types'

export type CandidateWorktree = Pick<
  Worktree,
  'id' | 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'
>
export type PaneEntryRef = Pick<AgentStatusEntry, 'connectionId'> &
  Partial<Pick<AgentStatusEntry, 'tabId' | 'paneSleep'>>

export function resolveActivityPaneExecutionHostId(
  state: AppState,
  worktreeId: string,
  paneKey?: string,
  entry?: PaneEntryRef,
  explicitPtyId?: string
): ExecutionHostId | undefined {
  const pane = paneKey ? parsePaneKey(paneKey) : null
  const projectedTab = paneKey
    ? state.agentStatusByPaneKey?.projection.row?.(paneKey)?.tab
    : undefined
  const tabId = pane?.tabId ?? entry?.tabId ?? projectedTab?.id
  if (tabId) {
    const tabHosts = new Set<ExecutionHostId>()
    for (const tab of state.unifiedTabsByWorktree?.[worktreeId] ?? []) {
      const id = tab.contentType === 'terminal' ? tab.entityId : tab.id
      if (id === tabId && tab.executionHostId) {
        tabHosts.add(tab.executionHostId)
      }
    }
    if (tabHosts.size === 1) {
      return tabHosts.values().next().value
    }
  }
  const ptyId =
    explicitPtyId ??
    (pane
      ? state.terminalLayoutsByTabId?.[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
      : undefined) ??
    entry?.paneSleep?.ptyId ??
    projectedTab?.ptyId ??
    (tabId ? state.tabsByWorktree?.[worktreeId]?.find((t) => t.id === tabId)?.ptyId : undefined) ??
    (tabId && state.ptyIdsByTabId?.[tabId]?.length === 1
      ? state.ptyIdsByTabId[tabId][0]
      : undefined)
  if (ptyId) {
    const runtimeEnvId = getRemoteRuntimePtyEnvironmentId(ptyId)
    if (runtimeEnvId) {
      return toRuntimeExecutionHostId(runtimeEnvId)
    }
    const sshConnId = parseAppSshPtyId(ptyId)?.connectionId
    if (sshConnId) {
      return toSshExecutionHostId(sshConnId)
    }
    if (!isRemoteRuntimePtyId(ptyId) && !ptyId.startsWith('ssh:') && entry?.connectionId === null) {
      return LOCAL_EXECUTION_HOST_ID
    }
  }
  return typeof entry?.connectionId === 'string' && entry.connectionId.length > 0
    ? getConnectionExecutionHostId(entry.connectionId)
    : undefined
}

export function collectCandidateWorktrees(
  state: AppState,
  worktreeId: string,
  nonSshOnly: boolean,
  repoMap: ReturnType<typeof getIndexedRepoMap>,
  defaultHostId: ExecutionHostId
): CandidateWorktree[] {
  const seen = new Set<ExecutionHostId>()
  const candidates: CandidateWorktree[] = []
  const push = (wt: CandidateWorktree): void => {
    const hostId = getWorktreeExecutionHostId(wt, repoMap.get(wt.repoId), defaultHostId)
    if ((nonSshOnly && hostId.startsWith('ssh:')) || seen.has(hostId)) {
      return
    }
    seen.add(hostId)
    candidates.push(wt)
  }
  for (const rows of Object.values(state.worktreesByRepo ?? {})) {
    for (const wt of rows) {
      if (wt.id === worktreeId) {
        push(wt)
      }
    }
  }
  for (const wt of findIndexedDetectedWorktrees(state.detectedWorktreesByRepo, worktreeId)) {
    push(wt)
  }
  if (candidates.length === 0) {
    const fallback = state.getKnownWorktreeById?.(worktreeId)
    if (fallback !== undefined) {
      push(fallback)
    }
  }
  return candidates
}
