import { useEffect, useState } from 'react'
import type { LayoutChangeEvent } from 'react-native'
import {
  PHONE_BAR_GAP,
  PHONE_BAR_KEY_PADDING,
  PHONE_BAR_KEY_SIZE,
  PHONE_BAR_LATCH_BORDER,
  PHONE_BAR_PADDING
} from './terminal-dock-styles'

export type PhoneBarWord = 'paste' | 'enter' | 'more'
export type PhoneBarWordWidths = Readonly<Record<PhoneBarWord, number>>

const wordKeyWidth = (textWidth: number, border = 0) =>
  Math.max(PHONE_BAR_KEY_SIZE, textWidth + 2 * (PHONE_BAR_KEY_PADDING + border))

/**
 * Whether ↑ ↓ ⌫ Paste Enter More all fit the bar as full-size keys, each word at its full width.
 * Words are measured, not assumed: the page build can't shrink a label to fit (it cuts it short with
 * an ellipsis), so a long language or a large text size has to leave ⌫ in ⋯ instead.
 */
export function phoneBarFitsDelete(barWidth: number, words: PhoneBarWordWidths): boolean {
  const needed =
    2 * PHONE_BAR_PADDING +
    5 * PHONE_BAR_GAP +
    3 * PHONE_BAR_KEY_SIZE +
    wordKeyWidth(words.paste) +
    wordKeyWidth(words.enter) +
    wordKeyWidth(words.more, PHONE_BAR_LATCH_BORDER)
  return barWidth >= needed
}

/**
 * ⌫ joins the phone bar while it fits and lives in ⋯ otherwise. The words are measured from hidden
 * copies that nothing on the bar changes, and the bar spans the dock, so neither measurement depends
 * on the answer: it settles on the first layout and changes only when the width, text or language do.
 */
export function usePhoneBarDeleteFit(
  cancelAccessoryRepeat: () => void,
  endKeyboardPress: (id: string) => void
) {
  // Unmeasured, ⌫ shows: most phones fit it, so they never see the bar change on mount.
  const [barWidth, setBarWidth] = useState<number | null>(null)
  const [words, setWords] = useState<PhoneBarWordWidths>({ paste: 0, enter: 0, more: 0 })
  const showDelete = barWidth === null || phoneBarFitsDelete(barWidth, words)
  // ⌫ leaving the bar mid-hold (a turn or a text size change) never gets its release.
  useEffect(() => {
    if (!showDelete) {
      cancelAccessoryRepeat()
      endKeyboardPress('backspace')
    }
  }, [showDelete, cancelAccessoryRepeat, endKeyboardPress])
  return {
    showDelete,
    onBarLayout: (event: LayoutChangeEvent) => setBarWidth(event.nativeEvent.layout.width),
    onWordLayout: (word: PhoneBarWord) => (event: LayoutChangeEvent) => {
      const width = event.nativeEvent.layout.width
      setWords((current) => (current[word] === width ? current : { ...current, [word]: width }))
    }
  }
}
