import { isHiddenCodexInstructionEvent } from '../items/codex-instruction-item'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexHistoryTranslator,
  type CodexJournalTranslator
} from './codex-structured-journal-contracts'

/** The live translator, which keeps the prior and current bot-instruction items out of the chat. */
export function liveCodexJournalTranslator(
  translation: Omit<CodexJournalTranslator, 'hideInstructionItem'> & CodexHistoryTranslator
): CodexJournalTranslator {
  const { restoreThread: _history, handle, ...live } = translation
  const instructionIds = new Set<string>()
  return {
    ...live,
    hideInstructionItem: (id) => {
      if (instructionIds.size < 2) {
        instructionIds.add(id)
      }
    },
    handle: (event) =>
      isHiddenCodexInstructionEvent(event, instructionIds) ? CODEX_JOURNAL_ADMITTED : handle(event)
  }
}
