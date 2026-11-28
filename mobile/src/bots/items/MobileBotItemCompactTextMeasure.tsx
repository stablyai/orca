// Measures entered text at the compact (one-row) field width via an off-screen, accessibility-hidden Text
// so layout expansion is derived purely from current inputs with no width-toggle feedback loop.
import { useEffect, useEffectEvent, type RefObject } from 'react'
import { StyleSheet, Text, type TextInputInstance } from 'react-native'
import { composerInputStylesSheet } from '../../components/composer-input/composer-input-styles'
import { useThemedStyles } from '../../theme/themed-styles'

export function MobileBotItemCompactTextMeasure({
  text,
  width,
  onHeight
}: {
  inputRef: RefObject<TextInputInstance | null>
  text: string
  width: number
  onHeight: (height: number) => void
}): React.JSX.Element | null {
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const report = useEffectEvent(onHeight)
  useEffect(() => {
    if (text === '' || width <= 0) {
      report(0)
    }
  }, [text, width])
  if (text === '' || width <= 0) {
    return null
  }
  return (
    <Text
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[composerInputStyles.messageText, styles.probe, { width }]}
      onLayout={(event) => onHeight(event.nativeEvent.layout.height)}
    >
      {text}
    </Text>
  )
}

const styles = StyleSheet.create({
  probe: {
    position: 'absolute',
    left: -9999,
    top: 0,
    opacity: 0
  }
})
