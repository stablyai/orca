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

// A slow skill lookup must not let the next click overtake it in the same draft.
const pending = new WeakMap<
  HTMLElement,
  { scopeKey: string | undefined; done: Promise<PluginViewReply> }
>()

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
  const { element, scopeKey } = front
  const current = (): typeof front | null => {
    if (!inTime()) {
      return null
    }
    const now = nativeChatComposerInFront()
    // A new chat's draft can be renamed meanwhile; it is still the same chat.
    return now?.element === element && now.scopeKey === (scopeKey && currentDraftScope(scopeKey))
      ? now
      : null
  }
  const previous = pending.get(element)
  const queued =
    previous && (previous.scopeKey && currentDraftScope(previous.scopeKey)) === scopeKey
  const write = async (): Promise<PluginViewReply> => {
    const target = queued ? current() : front
    if (!target) {
      return noChat()
    }
    const { handle } = target
    if ('text' in request) {
      if (!handle.insertAddedText?.(request.text)) {
        return fail('action_failed', 'The chat in front did not take the text.')
      }
      handle.focus()
      return { requestId, ok: true, inserted: 'text' }
    }
    const inserted = await handle.insertSkill?.(request.skill, () => current() !== null)
    if (!inserted) {
      return current()
        ? fail('action_failed', `The chat in front lists no skill named ${request.skill}.`)
        : noChat()
    }
    current()?.handle.focus()
    return { requestId, ok: true, inserted }
  }
  const done = queued ? previous.done.then(write, write) : write()
  pending.set(element, { scopeKey, done })
  try {
    return await done
  } finally {
    if (pending.get(element)?.done === done) {
      pending.delete(element)
    }
  }
}
