import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  Easing,
  PanResponder,
  Platform,
  Pressable,
  View,
  type PressableProps
} from 'react-native'
import {
  BrushCleaning,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CornerDownLeft,
  Delete,
  Lock,
  LockOpen,
  type LucideIcon
} from 'lucide-react-native'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { spacing } from '../../../theme/mobile-theme'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import type { TerminalDirectionPadPlacement } from '../../key-input/terminal-direction-pad-placement'
import {
  DIRECTION_PAD_HEIGHT,
  DIRECTION_PAD_WIDTH,
  TOOLBAR_HEIGHT,
  terminalToolbarStylesSheet
} from './terminal-toolbar-styles'

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
const builtIn = (id: string): TerminalAccessoryKey => BUILT_IN.get(id)!

type PadKey = { key: TerminalAccessoryKey; Icon: LucideIcon; arrow: boolean }

// Backspace and Interrupt in the top corners: some agent TUIs swallow the keyboard's own ⌫.
const ROWS: readonly (readonly (PadKey | null)[])[] = [
  [
    { key: builtIn('backspace'), Icon: Delete, arrow: false },
    { key: builtIn('arrowUp'), Icon: ChevronUp, arrow: true },
    { key: builtIn('ctrlC'), Icon: BrushCleaning, arrow: false }
  ],
  [
    { key: builtIn('arrowLeft'), Icon: ChevronLeft, arrow: true },
    { key: builtIn('enter'), Icon: CornerDownLeft, arrow: false },
    { key: builtIn('arrowRight'), Icon: ChevronRight, arrow: true }
  ],
  [null, { key: builtIn('arrowDown'), Icon: ChevronDown, arrow: true }, null]
]

const EDGE = spacing.sm
const IDLE_DIM_DELAY_MS = 2000
const IDLE_DIM_OPACITY = 0.3
const IDLE_DIM_FADE_OUT_MS = 240
const IDLE_DIM_FADE_IN_MS = 90
const PAD_CONTENT_STYLE = { width: '100%', alignItems: 'center' } as const

/** Clamps a placement so the whole pad stays over the terminal, between the screen sides. */
export function clampDirectionPadPlacement(
  left: number,
  bottom: number,
  width: number,
  maxBottom: number
): { left: number; bottom: number } {
  return {
    left: Math.min(Math.max(left, EDGE), Math.max(EDGE, width - DIRECTION_PAD_WIDTH - EDGE)),
    bottom: Math.min(Math.max(bottom, 0), Math.max(0, maxBottom - DIRECTION_PAD_HEIGHT))
  }
}

/**
 * The toolbar's floating pad: arrows that repeat while held, Enter in the middle, Backspace and
 * Interrupt in the corners. Drag the handle to move it; the lock keeps it where it is.
 */
export function MobileTerminalDirectionPad({
  placement,
  anchorCenter,
  width,
  maxBottom,
  pressProps,
  onPlacementChange
}: {
  placement: TerminalDirectionPadPlacement
  /** The D-pad toolbar button's centre, where an unmoved pad sits. */
  anchorCenter: number
  /** The dock's width. */
  width: number
  /** How far above the toolbar the pad may go: the terminal's height. */
  maxBottom: number
  pressProps: (key: TerminalAccessoryKey) => PressableProps
  onPlacementChange: (placement: TerminalDirectionPadPlacement, settled: boolean) => void
}) {
  const styles = useThemedStyles(terminalToolbarStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const [opacity] = useState(() => new Animated.Value(1))
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activePressRef = useRef(false)
  const activeDragRef = useRef(false)
  const animateOpacity = useCallback(
    (toValue: number, duration: number) => {
      Animated.timing(opacity, {
        toValue,
        duration,
        easing: Easing.out(Easing.quad),
        isInteraction: false,
        useNativeDriver: Platform.OS !== 'web'
      }).start()
    },
    [opacity]
  )
  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
  }, [])
  const scheduleIdleDim = useCallback(() => {
    clearIdleTimer()
    if (activePressRef.current || activeDragRef.current) {
      return
    }
    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null
      animateOpacity(IDLE_DIM_OPACITY, IDLE_DIM_FADE_OUT_MS)
    }, IDLE_DIM_DELAY_MS)
  }, [animateOpacity, clearIdleTimer])
  const wakePad = useCallback(() => {
    clearIdleTimer()
    animateOpacity(1, IDLE_DIM_FADE_IN_MS)
  }, [animateOpacity, clearIdleTimer])
  useEffect(() => {
    scheduleIdleDim()
    return () => {
      clearIdleTimer()
      opacity.stopAnimation()
    }
  }, [clearIdleTimer, opacity, scheduleIdleDim])
  const { left, bottom } = clampDirectionPadPlacement(
    placement.left ?? anchorCenter - DIRECTION_PAD_WIDTH / 2,
    placement.bottom,
    width,
    maxBottom
  )
  const latest = useRef({
    left,
    bottom,
    placement,
    width,
    maxBottom,
    onPlacementChange,
    wakePad,
    scheduleIdleDim
  })
  useLayoutEffect(() => {
    latest.current = {
      left,
      bottom,
      placement,
      width,
      maxBottom,
      onPlacementChange,
      wakePad,
      scheduleIdleDim
    }
  })
  const start = useRef({ left, bottom })
  const pan = useMemo(() => {
    const moved = (dx: number, dy: number, settled: boolean) => {
      const current = latest.current
      const next = clampDirectionPadPlacement(
        start.current.left + dx,
        start.current.bottom - dy,
        current.width,
        current.maxBottom
      )
      current.onPlacementChange({ ...current.placement, ...next }, settled)
    }
    return PanResponder.create({
      onStartShouldSetPanResponder: () => !latest.current.placement.locked,
      onMoveShouldSetPanResponder: () => !latest.current.placement.locked,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        activeDragRef.current = true
        latest.current.wakePad()
        start.current = { left: latest.current.left, bottom: latest.current.bottom }
      },
      onPanResponderMove: (_event, gesture) => moved(gesture.dx, gesture.dy, false),
      onPanResponderRelease: (_event, gesture) => {
        activeDragRef.current = false
        moved(gesture.dx, gesture.dy, true)
        latest.current.scheduleIdleDim()
      },
      onPanResponderTerminate: (_event, gesture) => {
        activeDragRef.current = false
        moved(gesture.dx, gesture.dy, true)
        latest.current.scheduleIdleDim()
      }
    })
  }, [])
  const padKeyPressProps = (key: TerminalAccessoryKey): PressableProps => {
    const base = pressProps(key)
    return {
      ...base,
      onPressIn: (event) => {
        activePressRef.current = true
        wakePad()
        base.onPressIn?.(event)
      },
      onPressOut: (event) => {
        activePressRef.current = false
        scheduleIdleDim()
        base.onPressOut?.(event)
      },
      onPress: (event) => {
        wakePad()
        base.onPress?.(event)
        scheduleIdleDim()
      }
    }
  }
  const LockIcon = placement.locked ? Lock : LockOpen
  return (
    <Animated.View
      style={[styles.pad, { left, bottom: TOOLBAR_HEIGHT + spacing.sm + bottom, opacity }]}
    >
      <View
        ref={keepsKeyboard}
        style={PAD_CONTENT_STYLE}
        role="group"
        accessibilityLabel={t('session.terminalToolbar.directionPad', 'D-pad')}
        onTouchStart={wakePad}
        onTouchEnd={scheduleIdleDim}
        onTouchCancel={scheduleIdleDim}
      >
        <View style={styles.padHandleRow}>
          <View
            style={styles.padHandleHit}
            {...pan.panHandlers}
            accessibilityLabel={t('session.terminalToolbar.moveDirectionPad', 'Move D-pad')}
          >
            <View style={[styles.padGrabber, placement.locked && styles.padGrabberLocked]} />
          </View>
          <Pressable
            style={({ pressed }) => [styles.padLock, pressed && styles.pressed]}
            onPressIn={() => {
              activePressRef.current = true
              wakePad()
            }}
            onPressOut={() => {
              activePressRef.current = false
              scheduleIdleDim()
            }}
            onPress={() => {
              wakePad()
              onPlacementChange({ ...placement, left, bottom, locked: !placement.locked }, true)
              scheduleIdleDim()
            }}
            accessibilityRole="button"
            accessibilityLabel={
              placement.locked
                ? t('session.terminalToolbar.unlockDirectionPad', 'Unlock D-pad position')
                : t('session.terminalToolbar.lockDirectionPad', 'Lock D-pad position')
            }
          >
            <LockIcon size={14} color={colors.textMuted} strokeWidth={2} />
          </Pressable>
        </View>
        {ROWS.map((row, rowIndex) => (
          <View key={rowIndex} style={styles.padRow}>
            {row.map((cell, cellIndex) =>
              cell ? (
                <Pressable
                  key={cell.key.id}
                  style={({ pressed }) => [
                    styles.padKey,
                    cell.arrow ? styles.padArrow : styles.padAction,
                    pressed && styles.pressed
                  ]}
                  {...padKeyPressProps(cell.key)}
                  accessibilityRole="button"
                >
                  <cell.Icon size={20} color={colors.textPrimary} strokeWidth={2} />
                </Pressable>
              ) : (
                <View key={`spacer-${cellIndex}`} style={styles.padSpacer} />
              )
            )}
          </View>
        ))}
      </View>
    </Animated.View>
  )
}
