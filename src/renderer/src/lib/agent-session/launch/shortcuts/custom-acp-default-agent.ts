// The custom ACP agent that new agent tabs in a workspace open, when it is this machine's default.

import {
  savedCustomAcpDefaultAgent,
  type CustomAcpAgent
} from '../../../../../../shared/agent-launch/custom-acp/custom-acp-agent'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'

/** Custom agents are defined in this machine's settings, so only its own workspaces run them. */
export function customAcpDefaultAgentForWorktree(
  state: Pick<AppState, (typeof workspaceOwnerKeys)[number]>,
  worktreeId: string
): CustomAcpAgent | null {
  const agent = savedCustomAcpDefaultAgent(state.settings)
  return agent && resolveStructuredAgentSessionOwner(state, worktreeId) === LOCAL_EXECUTION_HOST_ID
    ? agent
    : null
}

/** The workspace's custom default, read for a component: it follows settings and ownership only. */
export function useCustomAcpDefaultAgentForWorktree<R>(
  worktreeId: string,
  select: (agent: CustomAcpAgent | null) => R
): R {
  return useAppStoreFields(workspaceOwnerKeys, (state) =>
    select(customAcpDefaultAgentForWorktree(state, worktreeId))
  )
}
