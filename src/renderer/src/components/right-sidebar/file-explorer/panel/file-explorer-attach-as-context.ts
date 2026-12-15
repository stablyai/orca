import { attachResolvedPathsToActiveNativeChatComposer } from '@/components/native-chat/attachments/chips/native-chat-composer-path-attach'
import type { NativeChatResolvedPathOptions } from '@/components/native-chat/attachments/uploads/native-chat-resolved-path-ownership'

export function attachExplorerFileAsContext(
  filePath: string,
  connectionId?: string | null,
  options?: NativeChatResolvedPathOptions
): boolean {
  return attachResolvedPathsToActiveNativeChatComposer([filePath], connectionId, options)
}
