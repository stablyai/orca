import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { MobileBinarySwipe } from './MobileBinarySwipe'

export function MobileBinaryAskSwipe({
  question,
  total,
  freeText,
  disabled,
  onPick
}: {
  question: AskPrompt['questions'][number]
  total: number
  freeText: boolean
  disabled: boolean
  onPick: (index: number) => void
}) {
  if (
    total !== 1 ||
    !question.question.trim() ||
    question.multiSelect ||
    question.options.length !== 2 ||
    question.options.some((option) => !option.label.trim() || option.preview) ||
    freeText
  ) {
    return null
  }
  return (
    <MobileBinarySwipe
      leftLabel={question.options[1]!.label}
      rightLabel={question.options[0]!.label}
      disabled={disabled}
      onLeft={() => onPick(1)}
      onRight={() => onPick(0)}
    />
  )
}
