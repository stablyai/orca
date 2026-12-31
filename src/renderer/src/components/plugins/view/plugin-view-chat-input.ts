import {
  PLUGIN_VIEW_NO_CHAT_INPUT_CODE,
  type PluginViewReply,
  type PluginViewRequest
} from '#shared/plugins/view/plugin-view-protocol'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import {
  hasChatSurfaceInFront,
  nativeChatComposerInFront
} from '@/store/native-chat/mounted-composers/native-chat-composer-destination'

/** A frame's `chat.insertInput`: adds to the draft of the chat in front, and never sends it. */
export async function insertPluginChatInput(
  request: Extract<PluginViewRequest, { kind: 'insert-chat-input' }>
): Promise<PluginViewReply> {
  const { requestId } = request
  const fail = (code: string, message: string): PluginViewReply => ({
    requestId,
    ok: false,
    code,
    message
  })
  // One answer for every reason, so a plugin learns nothing about the chats or their drafts.
  const noChat = (): PluginViewReply =>
    fail(
      PLUGIN_VIEW_NO_CHAT_INPUT_CODE,
      'No single chat is in front with a message box that takes input.'
    )
  // Past it the plugin has been told the call failed, so nothing may go in any more.
  const inTime = (): boolean => Date.now() < request.answerBy
  const front = nativeChatComposerInFront()
  if (!inTime()) {
    return noChat()
  }
  if (!front) {
    return hasChatSurfaceInFront()
      ? fail('action_failed', 'The chat in front cannot take input right now.')
      : noChat()
  }
  const { handle, element, scopeKey } = front
  if ('text' in request) {
    if (!handle.insertAddedText?.(request.text)) {
      return fail('action_failed', 'The chat in front did not take the text.')
    }
    handle.focus()
    return { requestId, ok: true, inserted: 'text' }
  }
  const stillInFront = (): boolean => {
    const now = nativeChatComposerInFront()
    // A new chat's draft can be renamed meanwhile; it is still the same chat.
    return now?.element === element && now.scopeKey === (scopeKey && currentDraftScope(scopeKey))
  }
  const inserted = await handle.insertSkill?.(request.skill, () => inTime() && stillInFront())
  if (!inserted) {
    return stillInFront()
      ? fail('action_failed', `The chat in front lists no skill named ${request.skill}.`)
      : noChat()
  }
  handle.focus()
  return { requestId, ok: true, inserted }
}
