import {
  flushMobileNativeChatDraftSave,
  liveDrafts,
  tabOf
} from './mobile-native-chat-draft-persistence'
import { unsavedDraftTabs } from './mobile-native-chat-saved-draft-fit'
import { parseSavedDrafts, savedDraftsValue } from './mobile-native-chat-saved-drafts'

/** True once the draft as it is now, its pictures and files included, is persisted. */
export async function persistWholeMobileNativeChatDraft(scope: string): Promise<boolean> {
  const workspace = tabOf(scope)?.workspace
  if (!workspace) {
    return false
  }
  const draft = parseSavedDrafts(savedDraftsValue(liveDrafts(workspace, [scope])))
  // A full store can keep an earlier version of the draft and still report the save as done.
  if (draft.size === 0 || !(await flushMobileNativeChatDraftSave(scope))) {
    return false
  }
  const { tracker } = workspace
  return unsavedDraftTabs(tracker.rekey(draft), tracker.current()).size === 0
}
