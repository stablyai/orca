import type {
  AgentSessionModAsk,
  AgentSessionModAskAnswer
} from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

const UNDONE: AgentSessionModAskAnswer = { done: false }

/** Does what a mod's handler asked of this window. `pressed` is false when no button the person
 *  pressed led here: such a fill never replaces words they have typed. */
export async function answerNativeChatModAsk(
  ask: AgentSessionModAsk,
  composer: NativeChatComposerHandle | null,
  pressed: boolean
): Promise<AgentSessionModAskAnswer> {
  if (ask.kind === 'copy') {
    await window.api.ui.writeClipboardText(ask.text)
    return { done: true }
  }
  const draft = composer?.readDraft?.() ?? null
  if (draft === null) {
    return UNDONE
  }
  if (ask.kind === 'read') {
    return { done: true, ...draft }
  }
  if (!pressed && ask.mode === 'replace' && draft.text.trim() !== '') {
    return UNDONE
  }
  const at = { replace: 0, append: draft.text.length, insert: draft.cursor }[ask.mode]
  const text =
    ask.mode === 'replace' ? ask.text : draft.text.slice(0, at) + ask.text + draft.text.slice(at)
  const cursor = Math.min(text.length, ask.cursor ?? at + ask.text.length)
  return { done: composer?.writeDraft?.(text, cursor) === true }
}
