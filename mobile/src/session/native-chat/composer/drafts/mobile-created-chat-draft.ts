import { mobileNativeChatScopeKey } from '../../conversation/mobile-native-chat-scope-key'
import { flushMobileNativeChatDraftSave } from './mobile-native-chat-draft-persistence'
import { setMobileNativeChatDraftText } from './mobile-native-chat-draft-store'

/** Prefills a newly created structured chat's composer without overwriting text the user already typed. */
export async function seedMobileCreatedChatDraft(
  hostId: string | undefined,
  worktreeId: string,
  tabId: string | undefined,
  text: string | undefined
): Promise<void> {
  const draft = text?.trim()
  if (!hostId || !tabId || !draft) {
    return
  }
  const scope = mobileNativeChatScopeKey(hostId, worktreeId, tabId)
  if (!scope) {
    return
  }
  setMobileNativeChatDraftText(scope, (current) => (current === '' ? draft : current))
  await flushMobileNativeChatDraftSave(scope).catch(() => {})
}
