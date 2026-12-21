import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { isTerminalActivationSpawnSettled } from '@/components/terminal-pane/parking/retention/settled-activation-spawn'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { TerminalJumpList } from '../../../../../shared/plugins/workers/plugin-host-api-terminal-methods'
import {
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  PLUGIN_WORKSPACE_TERMINAL_LIMIT
} from '../../../../../shared/plugins/workers/plugin-host-api-workspace-context'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { isTabOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  findAmbiguousWorktreeIds,
  getPaletteOwnershipWorktreeIds,
  isUnifiedTabOwnedByWorktree
} from '@/lib/workspace/ownership/unified-tab-host-ownership'
import {
  activateWorkspaceTabPaletteResult,
  type WorkspaceTabPaletteActivationTarget
} from '@/lib/workspace/search/tabs/workspace-tab-palette-activation'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import { readLiveTerminalTabTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import type { AppState } from '@/store/types'

type Target = { worktreeId: string; tabId: string; identity: string }
let targets = new Map<string, Target>()

function liveTab(
  state: AppState,
  worktreeId: string,
  tabId: string,
  ambiguous = findAmbiguousWorktreeIds(getPaletteOwnershipWorktreeIds(state))
) {
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const matches = tabs.filter((t) => t.id === tabId)
  const tab = matches[0]
  if (
    matches.length !== 1 ||
    tab.contentType !== 'terminal' ||
    isFloatingWorkspaceId(worktreeId) ||
    hasWorktreeSleepIntent(worktreeId)
  ) {
    return null
  }
  const worktree = state.getKnownWorktreeById(worktreeId, tab.executionHostId)
  if (!worktree || !isUnifiedTabOwnedByWorktree(tab, worktree, ambiguous)) {
    return null
  }
  const executionHostId = tab.executionHostId ?? worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
  if (!isTabOwnedByThisWindow(worktreeId, tabId, executionHostId)) {
    return null
  }
  const { entityId, groupId } = tab
  const groups = (state.groupsByWorktree[worktreeId] ?? []).filter((g) => g.id === groupId)
  const terminals = (state.tabsByWorktree[worktreeId] ?? []).filter((t) => t.id === entityId)
  const terminal = terminals[0]
  if (
    groups.length !== 1 ||
    groups[0].worktreeId !== worktreeId ||
    !groups[0].tabOrder.includes(tabId) ||
    terminals.length !== 1 ||
    terminal.worktreeId !== worktreeId ||
    (terminal.pendingActivationSpawn && !isTerminalActivationSpawnSettled(state, entityId)) ||
    sleepingAgentRecordIndex.hasTabPrefix(state.sleepingAgentSessionsByPaneKey, entityId)
  ) {
    return null
  }
  const layout = state.terminalLayoutsByTabId[entityId]
  const live = state.ptyIdsByTabId[entityId] ?? []
  const active = layout?.activeLeafId
    ? layout.ptyIdsByLeafId?.[layout.activeLeafId]
    : terminal.ptyId
  if (
    !active ||
    state.pendingPtyShutdownIds[active] ||
    !live.includes(active) ||
    (!layout?.activeLeafId && live.length !== 1)
  ) {
    return null
  }
  const environment = getRemoteRuntimePtyEnvironmentId(active)
  if (
    isRemoteRuntimePtyId(active) &&
    (!environment ||
      (executionHostId !== toRuntimeExecutionHostId(environment) &&
        worktree.runtimeOwnerEnvironmentId !== environment))
  ) {
    return null
  }
  const activation = {
    executionHostId,
    worktreeId,
    tabId,
    groupId,
    entityId,
    contentType: 'terminal'
  } satisfies WorkspaceTabPaletteActivationTarget
  // A tab can keep its ids across a restart. Changing the active split alone keeps the target valid.
  const identity = JSON.stringify([
    activation,
    tab.createdAt,
    terminal.createdAt,
    terminal.generation ?? 0,
    environment && getRuntimeEnvironmentRevision(environment),
    [...live].sort()
  ])
  return { identity, activation, worktree, terminal }
}

export function listTerminalJumpTargets(retain: readonly string[] = []): TerminalJumpList {
  const state = useAppStore.getState()
  const ambiguous = findAmbiguousWorktreeIds(getPaletteOwnershipWorktreeIds(state))
  const previous = new Map(Array.from(targets, ([id, t]) => [t.identity, id]))
  const next = new Map<string, Target>()
  const list: TerminalJumpList = { targets: [], truncated: false }
  outer: for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    for (const { id: tabId, contentType } of tabs) {
      if (contentType !== 'terminal') {
        continue
      }
      const row = liveTab(state, worktreeId, tabId, ambiguous)
      if (!row) {
        continue
      }
      if (next.size === PLUGIN_WORKSPACE_TERMINAL_LIMIT) {
        list.truncated = true
        break outer
      }
      const { identity, terminal, worktree, activation } = row
      const targetId = previous.get(identity) ?? createNonSecureContextUuid()
      next.set(targetId, { worktreeId, tabId, identity })
      const title = terminal.customTitle || readLiveTerminalTabTitle(terminal.id, terminal.title)
      list.targets.push({
        targetId,
        title: title.slice(0, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
        workspace: resolveWorktreeDisplayName(worktree).slice(0, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
        hostId: activation.executionHostId.slice(0, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH)
      })
    }
  }
  // Keep the last published targets usable if another window fails this refresh.
  for (const id of retain) {
    const target = targets.get(id)
    if (target) {
      next.set(id, target)
    }
  }
  targets = next
  return list
}

export function jumpToTerminal(targetId: string, authorizeFocus?: () => Promise<boolean>): boolean {
  const target = targets.get(targetId)
  if (!target) {
    return false
  }
  const resolve = () => liveTab(useAppStore.getState(), target.worktreeId, target.tabId)
  const row = resolve()
  if (row?.identity !== target.identity) {
    targets.delete(targetId)
    return false
  }
  return (
    activateWorkspaceTabPaletteResult(row.activation, {
      existingTabOnly: true,
      authorizeFocus,
      stillLive: () => resolve()?.identity === target.identity
    }).status === 'activated'
  )
}
