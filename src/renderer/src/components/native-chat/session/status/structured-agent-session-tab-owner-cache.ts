import { SEAM_TAB_MAP_FIELDS } from '@/store/workspace-layout/seam-record-fields'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { worktreeOwnerRowsTokenOf } from '@/lib/workspace/ownership/worktree-owner-rows-token'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { StructuredTab } from './structured-agent-session-tabs'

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
