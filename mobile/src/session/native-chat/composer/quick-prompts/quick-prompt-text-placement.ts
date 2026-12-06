import { dictationSeparators } from '../../../../../../src/shared/speech/dictation/dictation-transcript-spacing'
import {
  splitDraftAtAnchor,
  type MobileDraftTextPlacement
} from '../../../../dictation/mobile-dictation-text-insertion'

export const placeQuickPromptText: MobileDraftTextPlacement = (draft, savedPrompt, anchor) => {
  // The field reports LF only, so a Windows-saved prompt kept as CRLF would misplace every later caret.
  const prompt = savedPrompt.replace(/\r\n?/g, '\n')
  const { before, after } = splitDraftAtAnchor(draft, anchor)
  const lineStart = before === '' || before.endsWith('\n')
  const lineEnd = after === '' || /^\r?\n/.test(after)
  const { leading, trailing } = prompt.includes('\n')
    ? { leading: lineStart ? '' : '\n', trailing: lineEnd ? '' : '\n' }
    : dictationSeparators(before, prompt, after)
  const head = `${before}${leading}${prompt}`
  return { text: `${head}${trailing}${after}`, caret: head.length }
}
