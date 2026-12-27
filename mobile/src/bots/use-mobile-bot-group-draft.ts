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
import { loadMobileNativeChatDrafts } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence'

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
    restoreRefused: (sent: string) =>
      setMobileNativeChatDraftText(key, (current) => appendReturnedDraftText(current, sent)),
    /** Takes a post `restoreRefused` put back out again, keeping words typed before it; false when it was edited. */
    clearReturned: (sent: string): boolean => {
      let taken = false
      setMobileNativeChatDraftText(key, (current) => {
        const kept = current.trimEnd()
        const returned = sent.trim()
        const before = kept.slice(0, kept.length - returned.length)
        const words = before.trimEnd()
        const startsParagraph = words === '' || before.slice(words.length).includes('\n\n')
        taken = kept.endsWith(returned) && startsParagraph
        return taken ? words : current
      })
      return taken
    }
  }
}
