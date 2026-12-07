// Measures entered text and a single-line reference at the compact (one-row) field width via off-screen,
// accessibility-hidden Texts so expansion adapts to Dynamic Type / fontScale with no feedback loop.
import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import { StyleSheet, Text, type TextInputInstance } from 'react-native'
import { composerInputStylesSheet } from '../../components/composer-input/composer-input-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import type { CompactTextMeasurement } from './bot-item-comment-box-expansion'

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
        style={[composerInputStyles.messageText, styles.probe]}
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
          style={[composerInputStyles.messageText, styles.probe, { width }]}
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

const styles = StyleSheet.create({
  probe: {
    position: 'absolute',
    left: -9999,
    top: 0,
    minHeight: 0,
    opacity: 0
  }
})
