import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Tab } from '../../../shared/workspace-layout/tab-groups/tab-types'
import { workspaceOwnerKeys } from './workspace/ownership/worktree-runtime-owner-state'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** Only legacy room tabs need to derive their host from the owning workspace. */
export function useBotGroupRoomOwner(tab: Tab | null): ExecutionHostId | null {
  return useAppStoreFieldsWhen(
    tab !== null && tab.executionHostId === undefined,
    workspaceOwnerKeys,
    (state) => tab && structuredAgentSessionOwnerForTab(state, tab),
    tab?.executionHostId ?? null
  )
}
