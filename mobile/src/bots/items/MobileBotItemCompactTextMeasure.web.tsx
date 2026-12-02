// Measures entered text and a single-line reference at the compact (one-row) field width via hidden
// mirror textareas so expansion adapts to font/line-height scaling with no width-toggle feedback loop.
import { useEffect, useEffectEvent, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { useTextInputContentHeight } from '../../platform/text-input/text-input-content-height'
import type { CompactTextMeasurement } from './bot-item-comment-box-expansion'

export function MobileBotItemCompactTextMeasure({
  inputRef,
  text,
  width,
  onMeasure
}: {
  inputRef: RefObject<TextInputInstance | null>
  text: string
  width: number
  onMeasure: (measurement: CompactTextMeasurement) => void
}): null {
  const oneLineHeight = useTextInputContentHeight(inputRef, 'M', Math.max(width, 120))
  const textHeight = useTextInputContentHeight(inputRef, text, width)
  const report = useEffectEvent(onMeasure)
  useEffect(() => {
    report({
      compactTextHeight: text === '' ? 0 : (textHeight ?? 0),
      oneLineHeight: oneLineHeight ?? 0
    })
  }, [text, textHeight, oneLineHeight])
  return null
}
