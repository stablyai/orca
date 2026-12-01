import type { StructuredAgentSessionReadEffects } from './structured-agent-session-read-owner-contract'
import { nativeChatShowsPromptSuggestions } from '../../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { createDocumentReplyTextInterest } from './document-viewer-visibility'

export function sessionReadActivations(
  sessionId: string,
  start: (effects: StructuredAgentSessionReadEffects, suggestions: boolean) => void,
  stop: () => void
) {
  const readers = new Map<symbol, StructuredAgentSessionReadEffects>()
  const replyTextShown = () =>
    [...readers.values()].some((reader) => reader.showsReplyText === true)
  const { replyText, noteReaders } = createDocumentReplyTextInterest(sessionId, replyTextShown)
  let wantsSuggestions: boolean | undefined
  const update = (force = false) => {
    const effects = readers.values().next().value
    if (!effects) {
      if (wantsSuggestions !== undefined) {
        stop()
      }
      wantsSuggestions = undefined
      return
    }
    const suggestions =
      [...readers.values()].some((reader) => !reader.background) &&
      nativeChatShowsPromptSuggestions(effects.getState().settings)
    if (force || suggestions !== wantsSuggestions) {
      if (wantsSuggestions !== undefined) {
        stop()
      }
      wantsSuggestions = suggestions
      start(effects, suggestions)
    }
  }
  return {
    get size() {
      return readers.size
    },
    replyText,
    add(effects: StructuredAgentSessionReadEffects) {
      const token = Symbol(sessionId)
      const before = replyTextShown()
      readers.set(token, effects)
      update()
      noteReaders(before)
      return () => {
        const shown = replyTextShown()
        readers.delete(token)
        noteReaders(shown)
        update()
      }
    },
    clear() {
      readers.clear()
      update()
    },
    resync: () => update(true)
  }
}
