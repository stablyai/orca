import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatComposerDraftImage } from '@/components/native-chat/drafts/native-chat-composer-draft-storage'
import { pendingCreationChatDraftScopeKey } from '@/lib/workspace/creation/pending-worktree-creation'

/** The first message shown while its workspace is still being created. It is not the chat's own
 *  message yet: once the chat starts, the transcript's row replaces it under another id. */
export function pendingNativeChatHeldMessage(
  creationId: string,
  text: string,
  images?: readonly NativeChatComposerDraftImage[]
): NativeChatMessage {
  return {
    id: `${pendingCreationChatDraftScopeKey(creationId)}:first-message`,
    role: 'user',
    blocks: [
      { type: 'text', text },
      ...(images ?? []).map(({ path }) => ({ type: 'image-ref' as const, path }))
    ],
    timestamp: null,
    source: 'transcript',
    // Held for a chat that has not started, so Reply and the like treat it as not yet sent.
    pendingSend: 'active'
  }
}
