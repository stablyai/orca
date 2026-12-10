import { useLayoutEffect, useMemo, useRef } from 'react'
import { PanResponder, View, useWindowDimensions } from 'react-native'
import type { MobileNativeChatAskSheetHeight } from '../../session/native-chat/input/prompts/MobileNativeChatAsk'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { botItemAskSheetAfterGesture, botItemAskSheetStep } from './bot-item-ask-sheet'

const MIN_TOUCH_TARGET = 44
/** The grabber's row over the card: its top pad and the 5 pt bar; the card's own top pad follows. */
export const ASK_SHEET_HANDLE_ROW = spacing.sm + 5 + spacing.xs

/** The answer sheet's grabber: a tap or a drag here alone steps its height, so the activity above
 *  and the card's own scroll keep their drags. */
export function MobileBotItemAskSheetHandle({
  height,
  onHeight,
  onFold
}: {
  height: MobileNativeChatAskSheetHeight
  onHeight: (height: MobileNativeChatAskSheetHeight) => void
  onFold: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const window = useWindowDimensions()
  const settle = (next: MobileNativeChatAskSheetHeight | 'fold'): void => {
    if (next === 'fold') {
      onFold()
    } else {
      onHeight(next)
    }
  }
  const latest = useRef({ height, settle, windowHeight: window.height })
  useLayoutEffect(() => {
    latest.current = { height, settle, windowHeight: window.height }
  })
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderRelease: (_event, gesture) => {
          const current = latest.current
          current.settle(
            botItemAskSheetAfterGesture(current.height, {
              dy: gesture.dy,
              endY: gesture.y0 + gesture.dy,
              windowHeight: current.windowHeight
            })
          )
        }
      }),
    []
  )
  const names: Record<MobileNativeChatAskSheetHeight, string> = {
    low: t('bots.items.ask.sheetLow', 'Options only'),
    mid: t('bots.items.ask.sheetMid', 'Standard'),
    high: t('bots.items.ask.sheetHigh', 'Full context')
  }
  return (
    <>
      <View style={styles.row} pointerEvents="none">
        <View style={styles.bar} />
      </View>
      <View
        {...pan.panHandlers}
        testID="bot-item-ask-sheet-handle"
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={t('bots.items.ask.sheetHandle', 'Answer card size')}
        accessibilityValue={{ text: names[height] }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) =>
          settle(
            botItemAskSheetStep(height, nativeEvent.actionName === 'increment' ? 'up' : 'down')
          )
        }
        style={styles.hit}
      />
    </>
  )
}

const HIT_WIDTH = 160

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: ASK_SHEET_HANDLE_ROW,
    alignItems: 'center',
    paddingTop: spacing.sm
  },
  // The drawers' grabber: 36 × 5 at half the muted text.
  bar: {
    width: 36,
    height: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.textMuted,
    opacity: 0.5
  },
  // 44 to the touch, reaching into the card's top pad under the row.
  hit: {
    position: 'absolute',
    top: 0,
    left: '50%',
    width: HIT_WIDTH,
    height: MIN_TOUCH_TARGET,
    marginLeft: -HIT_WIDTH / 2
  }
}))
