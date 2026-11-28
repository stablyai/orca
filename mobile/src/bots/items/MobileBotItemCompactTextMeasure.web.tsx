// Measures entered text at the compact (one-row) field width via a hidden mirror textarea so layout
// expansion is derived purely from current inputs with no width-toggle feedback loop.
import { useEffect, useEffectEvent, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { useTextInputContentHeight } from '../../platform/text-input/text-input-content-height'

export function MobileBotItemCompactTextMeasure({
  inputRef,
  text,
  width,
  onHeight
}: {
  inputRef: RefObject<TextInputInstance | null>
  text: string
  width: number
  onHeight: (height: number) => void
}): null {
  const height = useTextInputContentHeight(inputRef, text, width)
  const report = useEffectEvent(onHeight)
  useEffect(() => {
    report(text === '' ? 0 : (height ?? 0))
  }, [text, height])
  return null
}
