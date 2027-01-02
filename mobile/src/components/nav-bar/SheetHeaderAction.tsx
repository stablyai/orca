import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { ArrowUp, Check, ChevronLeft, RotateCcw, X } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useStartTick } from '../../platform/haptics/start-tick'
import { MOVES_ON } from '../../platform/repeat-tap'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { pressFeedbackStyle } from '../controls/press-feedback'
import { glassFillEdge, glassSurface } from '../glass/glass-surface'
import { ControlSwap, SwapFace } from '../motion/ControlSwap'
import { MotionView } from '../motion/css-transition'
import { NAV_BAR_BUTTON_SIZE } from './NavBarButton'

export const SHEET_SYMBOLS = {
  close: X,
  back: ChevronLeft,
  reset: RotateCcw,
  check: Check,
  send: ArrowUp
} as const

export type SheetTextAction = {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  /** Drawn as iOS draws it, on a round button; the label is then only spoken. */
  symbol?: keyof typeof SHEET_SYMBOLS
}

/** One side's action: a round button when it has a symbol, else its word. */
export function HeaderAction(props: { action: SheetTextAction; emphasis: boolean }) {
  return props.action.symbol ? <SymbolAction {...props} /> : <TextAction {...props} />
}

function SymbolAction({ action }: { action: SheetTextAction }) {
  const notePress = useStartTick(action.busy === true)
  const colors = useMobileColors()
  const styles = useThemedStyles(sheetHeaderActionStylesSheet)
  const reduceMotion = useReduceMotion()
  const commits = action.symbol === 'check' || action.symbol === 'send'
  const Icon = SHEET_SYMBOLS[action.symbol ?? 'check']
  return (
    <Pressable
      {...(action.symbol === 'back' && MOVES_ON)}
      onPress={() => {
        notePress()
        action.onPress()
      }}
      disabled={action.disabled || action.busy}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled: action.disabled === true, busy: action.busy === true }}
      // react-native-web maps aria-busy but not accessibilityState.busy.
      aria-busy={action.busy || undefined}
    >
      {({ pressed }) => (
        <MotionView
          style={[
            styles.symbol,
            commits ? styles.actionFilled : styles.actionGlass,
            commits && action.disabled && styles.symbolOff,
            !commits && action.disabled && styles.actionDisabled,
            pressFeedbackStyle('glass', pressed, { fill: colors.translucentFill, reduceMotion })
          ]}
        >
          <ControlSwap swapKey={action.busy ? 'busy' : 'idle'} icon>
            {action.busy ? (
              <ActivityIndicator
                size="small"
                color={commits ? colors.onAccent : colors.textPrimary}
              />
            ) : (
              <Icon
                size={action.symbol === 'back' ? 28 : action.symbol === 'reset' ? 21 : 24}
                strokeWidth={2}
                color={
                  !commits
                    ? colors.textPrimary
                    : action.disabled
                      ? colors.textMuted
                      : colors.onAccent
                }
              />
            )}
          </ControlSwap>
        </MotionView>
      )}
    </Pressable>
  )
}

function TextAction({ action, emphasis }: { action: SheetTextAction; emphasis: boolean }) {
  const notePress = useStartTick(action.busy === true)
  const colors = useMobileColors()
  const styles = useThemedStyles(sheetHeaderActionStylesSheet)
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      onPress={() => {
        notePress()
        action.onPress()
      }}
      disabled={action.disabled || action.busy}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled: action.disabled === true, busy: action.busy === true }}
      // react-native-web maps aria-busy but not accessibilityState.busy.
      aria-busy={action.busy || undefined}
      style={[styles.actionTarget, action.disabled && styles.actionDisabled]}
    >
      {({ pressed }) => (
        <MotionView
          style={[
            styles.action,
            emphasis ? styles.actionFilled : styles.actionGlass,
            pressFeedbackStyle('glass', pressed, { fill: colors.translucentFill, reduceMotion })
          ]}
        >
          <View style={styles.actionPad} />
          {/* Hidden, not gone: the header keeps its layout while the spinner stands over the word. */}
          <SwapFace shown={!action.busy} style={styles.actionFace}>
            <Text
              style={[
                styles.actionLabel,
                emphasis && styles.actionEmphasis,
                emphasis && styles.actionOnFill
              ]}
              numberOfLines={1}
            >
              {action.label}
            </Text>
          </SwapFace>
          <View pointerEvents="none" style={styles.actionSpinner}>
            <ControlSwap swapKey={action.busy ? 'busy' : 'idle'} icon>
              {action.busy ? (
                <ActivityIndicator
                  size="small"
                  color={emphasis ? colors.onAccent : colors.textPrimary}
                />
              ) : null}
            </ControlSwap>
          </View>
          <View style={styles.actionPad} />
        </MotionView>
      )}
    </Pressable>
  )
}

export const sheetHeaderActionStylesSheet = themedStyleSheet((colors, scheme) => ({
  // Give up the extra padding before truncating a long action.
  actionPad: { width: spacing.sm, flexShrink: 1 },
  actionTarget: { maxWidth: '100%', minHeight: 44, justifyContent: 'center' },
  action: {
    maxWidth: '100%',
    minHeight: NAV_BAR_BUTTON_SIZE,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radii.button,
    justifyContent: 'center'
  },
  actionGlass: glassSurface('bar', scheme, {
    backgroundColor: colors.sheetGroup,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder
  }),
  // The sheet's one commit is filled in the accent, as iOS's prominent button.
  actionFilled: { backgroundColor: colors.accentBlue, ...glassFillEdge(scheme) },
  actionOnFill: { color: colors.onAccent },
  symbol: {
    width: NAV_BAR_BUTTON_SIZE,
    height: NAV_BAR_BUTTON_SIZE,
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Grey until there is something to commit.
  symbolOff: { backgroundColor: colors.translucentFill, boxShadow: undefined },
  actionDisabled: {
    opacity: feedback.disabledOpacity
  },
  actionFace: { maxWidth: '100%' },
  actionLabel: {
    ...type.navAction,
    flexShrink: 0,
    color: colors.textPrimary
  },
  actionEmphasis: {
    fontWeight: '600'
  },
  actionSpinner: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' }
}))
