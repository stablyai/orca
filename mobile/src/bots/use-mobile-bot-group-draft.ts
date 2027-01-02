import { useCallback, useEffect, useRef, type SetStateAction } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import {
  clearMobileNativeChatDraftForSend,
  editMobileNativeChatDraft,
  readMobileNativeChatDraftEditGeneration,
  setMobileNativeChatDraftText,
  useMobileNativeChatDraft
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { appendReturnedDraftText } from '../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { useNotificationReplyChatDraft } from '../notifications/reply/use-notification-reply-chat-draft'
import { draftTextHash } from '../drafts/durable-draft-rows'
import {
  loadMobileNativeChatDrafts,
  saveMobileNativeChatDraft
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import type { MobileNativeChatUnconfirmedPost } from '../session/native-chat/composer/drafts/mobile-native-chat-saved-drafts'

// A group's rooms keep their drafts as chat tabs (mobileNativeChatScopeKey's shape) of a workspace named
// for the group, which no worktree id takes; one row per group, so a page deleting one rewrites no other's.
export function mobileBotGroupDraftWorkspaceId(
  groupId: string,
  executionHost?: ExecutionHostId
): string {
  return executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID
    ? `bot-groups:${executionHost}:${groupId}`
    : `bot-groups:${groupId}`
}

/** A room's draft key, a chat tab's scope so it is saved like one: the group's id for its original
 *  room, a thread's id for that thread. */
export function mobileBotGroupDraftKey(
  hostId: string,
  groupId: string,
  roomId: string,
  executionHost?: ExecutionHostId
): string {
  return `${hostId}\0${mobileBotGroupDraftWorkspaceId(groupId, executionHost)}\0${roomId}`
}

/** A group room's composer text and photos, kept and saved with chat's drafts, so they outlive the
 *  room's page. */
export function useMobileBotGroupDraft(
  hostId: string,
  groupId: string,
  roomId: string,
  executionHost?: ExecutionHostId
) {
  const key = mobileBotGroupDraftKey(hostId, groupId, roomId, executionHost)
  const workspaceId = mobileBotGroupDraftWorkspaceId(groupId, executionHost)
  useNotificationReplyChatDraft(hostId, workspaceId, key)
  useEffect(() => {
    void loadMobileNativeChatDrafts(hostId, workspaceId)
  }, [hostId, workspaceId])
  const text = useMobileNativeChatDraft(key)
  const editGenerationRef = useRef(0)
  const edit = useCallback(
    (value: SetStateAction<string>) => {
      editGenerationRef.current += 1
      editMobileNativeChatDraft(key, value)
    },
    [key]
  )
  return {
    key,
    text,
    edit,
    getEditGeneration: () => editGenerationRef.current,
    // Cleared at send like native chat: an edit made meanwhile survives, and a refused post comes back.
    clearForSend: (sent: string) =>
      clearMobileNativeChatDraftForSend(key, readMobileNativeChatDraftEditGeneration(key), sent),
    restoreRefused: (sent: string): string => {
      let restored = sent
      setMobileNativeChatDraftText(key, (current) => {
        restored = appendReturnedDraftText(current, sent)
        return restored
      })
      return draftTextHash(restored.trim())
    },
    /** Takes a post `restoreRefused` put back out again, keeping words typed before it; false when edited since. */
    clearReturned: (
      returned: Pick<MobileNativeChatUnconfirmedPost, 'textHash' | 'textLength' | 'restoredHash'>
    ): boolean => {
      let taken = false
      let remaining = ''
      setMobileNativeChatDraftText(key, (current) => {
        const trimmed = current.trim()
        const unchanged = returned.restoredHash
          ? draftTextHash(trimmed) === returned.restoredHash
          : trimmed.length === returned.textLength && draftTextHash(trimmed) === returned.textHash
        if (!unchanged) {
          return current
        }
        const kept = current.trimEnd()
        if (kept.length < returned.textLength) {
          return current
        }
        const before = kept.slice(0, kept.length - returned.textLength)
        const suffix = kept.slice(kept.length - returned.textLength)
        const words = before.trimEnd()
        const startsParagraph = words === '' || before.slice(words.length).includes('\n\n')
        taken = draftTextHash(suffix) === returned.textHash && startsParagraph
        remaining = words
        return taken ? words : current
      })
      if (taken && remaining !== '') {
        saveMobileNativeChatDraft(key, 'immediate', true, true)
      }
      return taken
    }
  }
}
