import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { NativeChatNavigationOptions } from './use-native-chat-transcript-navigation'
import { useNativeChatVisualOwner } from '../../media/visuals/native-chat-visual-owner'

/** The host and workspace a question's jump must match to land in this chat. */
export function useNativeChatQuestionOwner(): Pick<
  NativeChatNavigationOptions,
  'hostId' | 'workspaceId'
> {
  const owner = useNativeChatVisualOwner()
  return {
    hostId: owner ? getRuntimeTargetHostId(owner.target) : undefined,
    workspaceId: owner?.worktreeId
  }
}
