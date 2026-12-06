// Measures entered text and a single-line reference at the compact (one-row) field width via off-screen,
// accessibility-hidden Texts so expansion adapts to Dynamic Type / fontScale with no feedback loop.
import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { composerInputStylesSheet } from '../../components/composer-input/composer-input-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import { Text } from '../../ui/primitives'
import type { CompactTextMeasurement } from './bot-item-comment-box-expansion'

// The probes measure in the comment field's own text style (the chat composer's), so they keep its
// size and leading; only its floor goes, so one line measures one line.
const NO_MIN_HEIGHT = { minHeight: 0 }

export function MobileBotItemCompactTextMeasure({
  text,
  width,
  onMeasure
}: {
  inputRef: RefObject<TextInputInstance | null>
  text: string
  width: number
  onMeasure: (measurement: CompactTextMeasurement) => void
}): React.JSX.Element | null {
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const latestRef = useRef<CompactTextMeasurement>({ compactTextHeight: 0, oneLineHeight: 0 })
  const report = useEffectEvent(onMeasure)
  useEffect(() => {
    if (text === '' || width <= 0) {
      latestRef.current.compactTextHeight = 0
      report({ ...latestRef.current })
    }
  }, [text, width])
  if (width <= 0) {
    return null
  }
  return (
    <>
      <Text
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        numberOfLines={1}
        className="absolute top-0 -left-[9999px] opacity-0"
        style={[composerInputStyles.messageText, NO_MIN_HEIGHT]}
        onLayout={(event) => {
          latestRef.current.oneLineHeight = event.nativeEvent.layout.height
          onMeasure({ ...latestRef.current })
        }}
      >
        M
      </Text>
      {text !== '' ? (
        <Text
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          className="absolute top-0 -left-[9999px] opacity-0"
          style={[composerInputStyles.messageText, NO_MIN_HEIGHT, { width }]}
          onLayout={(event) => {
            latestRef.current.compactTextHeight = event.nativeEvent.layout.height
            onMeasure({ ...latestRef.current })
          }}
        >
          {text}
        </Text>
      ) : null}
    </>
  )
}
