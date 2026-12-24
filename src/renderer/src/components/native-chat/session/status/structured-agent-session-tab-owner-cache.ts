import { onScreenWorkspaceIds } from '@/attention/agent-auto-ack-targets'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { MAX_LIVE_AGENT_STATUSES } from '@/store/slices/agent-status/live-status/agent-status-capacity-eviction'
import { useAppStore } from '@/store'
import { SEAM_TAB_MAP_FIELDS } from '@/store/workspace-layout/seam-record-fields'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { worktreeOwnerRowsTokenOf } from '@/lib/workspace/ownership/worktree-owner-rows-token'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  getStructuredAgentSessionTabsInWorkspace,
  type StructuredTab
} from './structured-agent-session-tabs'
import type { Member } from './structured-agent-session-status-membership'

export const ownerInputs = [SEAM_TAB_MAP_FIELDS[1], ...workspaceOwnerKeys] as const

// Rank/unread/activity row patches keep row ownership, so they must not re-walk every session tab.
export function ownerInputChanged(state: AppState, previous: AppState): boolean {
  return workspaceOwnerKeys.some(
    (key) =>
      state[key] !== previous[key] && ownerInputToken(state, key) !== ownerInputToken(previous, key)
  )
}

function ownerInputToken(state: AppState, key: keyof WorktreeRuntimeOwnerState): unknown {
  return key === 'worktreesByRepo'
    ? worktreeOwnerRowsTokenOf(selectWorktreesByRepo(state))
    : state[key]
}

/** Owners only change with owner inputs, so feed ticks and tab-map edits reuse each tab's resolution. */
export function createTabOwnerCache(): (
  state: AppState,
  tab: StructuredTab
) => ExecutionHostId | null {
  let inputs: unknown[] | null = null
  let owners = new WeakMap<StructuredTab, ExecutionHostId | null>()
  return (state, tab) => {
    const next = workspaceOwnerKeys.map((key) => ownerInputToken(state, key))
    if (!inputs || next.some((input, index) => input !== inputs?.[index])) {
      inputs = next
      owners = new WeakMap()
    }
    if (!owners.has(tab)) {
      owners.set(tab, structuredAgentSessionOwnerForTab(state, tab))
    }
    return owners.get(tab) ?? null
  }
}

const VISIBLE_WORKSPACE_KEYS = [
  'activeView',
  'activeWorktreeId',
  'floatingWorkspacePanelOpen',
  'floatingWorkspaceEnabledForWindow',
  'settings'
] as const

export function subscribeVisibleEvictedChats(args: {
  members: ReadonlyMap<string, Member>
  isDisposed: () => boolean
  forgetBurst: (member: Member) => void
  onRevive: (members: Member[]) => void
}) {
  let seenCapacity = useAppStore.getState().agentStatusByPaneKey.size >= MAX_LIVE_AGENT_STATUSES
  const markCapacity = (): void => {
    seenCapacity ||= useAppStore.getState().agentStatusByPaneKey.size >= MAX_LIVE_AGENT_STATUSES
  }
  const unsubscribe = useAppStore.subscribeKeys(
    VISIBLE_WORKSPACE_KEYS,
    (state: AppState, previous: AppState) => {
      if (args.isDisposed()) {
        return
      }
      seenCapacity ||= state.agentStatusByPaneKey.size >= MAX_LIVE_AGENT_STATUSES
      if (!seenCapacity) {
        return
      }
      const prevVisible = onScreenWorkspaceIds(previous)
      const revived: Member[] = []
      for (const workspaceId of onScreenWorkspaceIds(state)) {
        if (prevVisible.includes(workspaceId)) {
          continue
        }
        for (const tab of getStructuredAgentSessionTabsInWorkspace(
          state.unifiedTabsByWorktree,
          workspaceId
        )) {
          const member = args.members.get(chatPaneKey(tab.entityId))
          if (
            member?.status &&
            (member.status.summary !== null || member.status.failedAt !== null) &&
            !state.agentStatusByPaneKey.has(member.paneKey)
          ) {
            args.forgetBurst(member)
            member.status = undefined
            member.captured = undefined
            revived.push(member)
          }
        }
      }
      if (revived.length > 0) {
        args.onRevive(revived)
      }
    }
  )
  return { markCapacity, unsubscribe }
}

export function subscribeStatusBridgeStore(args: {
  members: ReadonlyMap<string, Member>
  isDisposed: () => boolean
  getTabsSource: () => AppState['unifiedTabsByWorktree'] | null
  onReconcile: (ownersChanged: boolean) => void
  forgetBurst: (member: Member) => void
  onRevive: (members: Member[]) => void
}) {
  const unsubOwners = useAppStore.subscribeKeys(ownerInputs, (state, previous) => {
    if (args.isDisposed()) {
      return
    }
    const ownersChanged = ownerInputChanged(state, previous)
    if (ownersChanged || useAppStore.getState().unifiedTabsByWorktree !== args.getTabsSource()) {
      args.onReconcile(ownersChanged)
    }
  })
  const visible = subscribeVisibleEvictedChats(args)
  return {
    markCapacity: visible.markCapacity,
    unsubscribe: () => {
      unsubOwners()
      visible.unsubscribe()
    }
  }
}
