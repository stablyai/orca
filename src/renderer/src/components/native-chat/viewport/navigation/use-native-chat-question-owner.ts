import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'

/** The host and workspace a question's jump must match to land in this chat. */
export function useNativeChatQuestionOwner(): {
  hostId: ExecutionHostId | undefined
  workspaceId: string | undefined
} {
  const owner = useNativeChatVisualOwner()
  return {
    hostId: owner ? getRuntimeTargetHostId(owner.target) : undefined,
    workspaceId: owner?.worktreeId
  }
}
