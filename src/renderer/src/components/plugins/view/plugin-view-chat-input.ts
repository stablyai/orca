import {
  PLUGIN_VIEW_NO_CHAT_INPUT_CODE,
  type PluginViewReply,
  type PluginViewRequest
} from '#shared/plugins/view/plugin-view-protocol'
import { nativeChatComposerInFront } from '@/store/native-chat/mounted-composers/native-chat-composer-destination'

/** A frame's `chat.insertInput`: adds to the draft of the chat in front, and never sends it. */
export function insertPluginChatInput(
  request: Extract<PluginViewRequest, { kind: 'insert-chat-input' }>
): PluginViewReply {
  const { requestId } = request
  const fail = (code: string, message: string): PluginViewReply => ({
    requestId,
    ok: false,
    code,
    message
  })
  const composer = nativeChatComposerInFront()
  if (!composer) {
    // One answer for every reason, so a plugin learns nothing about the chats or their drafts.
    return fail(
      PLUGIN_VIEW_NO_CHAT_INPUT_CODE,
      'No single chat is in front with a message box that takes input.'
    )
  }
  if ('text' in request) {
    if (!composer.insertAddedText?.(request.text)) {
      return fail('action_failed', 'The chat in front did not take the text.')
    }
    composer.focus()
    return { requestId, ok: true, inserted: 'text' }
  }
  const inserted = composer.insertSkill?.(request.skill)
  if (!inserted) {
    return fail('action_failed', `The chat in front lists no skill named ${request.skill}.`)
  }
  composer.focus()
  return { requestId, ok: true, inserted }
}
