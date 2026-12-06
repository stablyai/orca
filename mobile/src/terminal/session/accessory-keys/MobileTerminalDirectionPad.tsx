import { useLayoutEffect, useMemo, useRef } from 'react'
import { PanResponder, type PressableProps } from 'react-native'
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
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { Icon } from '../../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../../ui/primitives'
import { pressFillStyle, pressScaleStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import type { TerminalDirectionPadPlacement } from '../../key-input/terminal-direction-pad-placement'
import {
  DIRECTION_PAD_HEIGHT,
  DIRECTION_PAD_WIDTH,
  TOOLBAR_GAP,
  TOOLBAR_HEIGHT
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

const EDGE = 8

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
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const { left, bottom } = clampDirectionPadPlacement(
    placement.left ?? anchorCenter - DIRECTION_PAD_WIDTH / 2,
    placement.bottom,
    width,
    maxBottom
  )
  const latest = useRef({ left, bottom, placement, width, maxBottom, onPlacementChange })
  useLayoutEffect(() => {
    latest.current = { left, bottom, placement, width, maxBottom, onPlacementChange }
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
        start.current = { left: latest.current.left, bottom: latest.current.bottom }
      },
      onPanResponderMove: (_event, gesture) => moved(gesture.dx, gesture.dy, false),
      onPanResponderRelease: (_event, gesture) => moved(gesture.dx, gesture.dy, true),
      onPanResponderTerminate: (_event, gesture) => moved(gesture.dx, gesture.dy, true)
    })
  }, [])
  const LockIcon = placement.locked ? Lock : LockOpen
  return (
    <View
      ref={keepsKeyboard}
      // DIRECTION_PAD_WIDTH: three 44 keys and two 4 gaps.
      className="absolute z-30 w-35 items-center"
      style={{ left, bottom: TOOLBAR_HEIGHT + TOOLBAR_GAP + bottom }}
      role="group"
      accessibilityLabel={t('session.terminalToolbar.directionPad', 'D-pad')}
    >
      <View className="mb-1 h-7 w-full items-center justify-center">
        <View
          className="h-7 w-18 items-center justify-center"
          {...pan.panHandlers}
          accessibilityLabel={t('session.terminalToolbar.moveDirectionPad', 'Move D-pad')}
        >
          {/* Paper's sheet grabber, dimmed while the pad is locked in place. */}
          <View className={cn('h-1 w-8 rounded-full bg-input', placement.locked && 'opacity-50')} />
        </View>
        <Pressable
          className="absolute right-0 size-7"
          hitSlop={8}
          onPress={() =>
            onPlacementChange({ ...placement, left, bottom, locked: !placement.locked }, true)
          }
          accessibilityRole="button"
          accessibilityLabel={
            placement.locked
              ? t('session.terminalToolbar.unlockDirectionPad', 'Unlock D-pad position')
              : t('session.terminalToolbar.lockDirectionPad', 'Lock D-pad position')
          }
        >
          {({ pressed }) => (
            <MotionSurface
              className="size-7 items-center justify-center rounded-full"
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              <Icon icon={LockIcon} size={16} color={colors.mutedForeground} />
            </MotionSurface>
          )}
        </Pressable>
      </View>
      {ROWS.map((row, rowIndex) => (
        <View key={rowIndex} className="mb-1 flex-row gap-1">
          {row.map((cell, cellIndex) =>
            cell ? (
              <Pressable key={cell.key.id} {...pressProps(cell.key)} accessibilityRole="button">
                {({ pressed }) => (
                  // Arrows sit raised on the popover; the other keys sit back on the card.
                  <MotionSurface
                    className={cn(
                      'size-11 items-center justify-center rounded-md',
                      cell.arrow ? 'bg-popover shadow-menu' : 'border border-separator bg-card'
                    )}
                    style={pressScaleStyle(pressed, reduceMotion)}
                  >
                    <Icon icon={cell.Icon} size={20} color={colors.foreground} />
                  </MotionSurface>
                )}
              </Pressable>
            ) : (
              <View key={`spacer-${cellIndex}`} className="size-11" />
            )
          )}
        </View>
      ))}
    </View>
  )
}
