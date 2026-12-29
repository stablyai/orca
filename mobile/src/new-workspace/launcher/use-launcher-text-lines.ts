import { useWindowDimensions } from 'react-native'
import {
  COMPOSER_CONTROL_SIZE,
  LARGE_LINE_HEIGHT,
  linesHeight,
  MESSAGE_PADDING_VERTICAL
} from '../../components/composer-input/composer-input-styles'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useWindowBottomKeyboardHeight } from '../../platform/keyboard/use-window-bottom-keyboard-height'
import { spacing } from '../../theme/mobile-theme'
import { FIELD_EDGE, FIELD_PADDING, FIELD_PADDING_TOP } from './launcher-styles'

/** On a phone held sideways the keyboard would cover where the task goes. */
export const MIN_ROOMY_HEIGHT = 430
/** The project row and the gap under it. */
export const WHERE_ROW_HEIGHT = 44 + spacing.xs
const OPEN_SHARE = 0.24
const SIDEWAYS_LINES = 2
const FIELD_AROUND_LINES =
  2 * FIELD_EDGE + FIELD_PADDING_TOP + spacing.sm + COMPOSER_CONTROL_SIZE + FIELD_PADDING
// The grabber, the field around its lines, the sheet's own bottom inset, and the gap it keeps above.
const AROUND_TEXT = 25 + 2 * MESSAGE_PADDING_VERTICAL + FIELD_AROUND_LINES + 2 * spacing.lg

const openLines = (windowHeight: number) =>
  windowHeight < MIN_ROOMY_HEIGHT
    ? SIDEWAYS_LINES
    : Math.floor((windowHeight * OPEN_SHARE) / LARGE_LINE_HEIGHT)

/** Room to write by default, growing or giving way so the toolbar stays above the keyboard. */
export function useLauncherTextLines(aroundText: number): { min: number; max: number } {
  const { height } = useWindowDimensions()
  const { top, bottom } = useWindowSafeAreaInsets()
  const covered = top + Math.max(bottom, useWindowBottomKeyboardHeight(bottom))
  const free = height - covered - AROUND_TEXT - aroundText
  const max = Math.max(1, Math.floor(free / LARGE_LINE_HEIGHT))
  return { min: Math.min(openLines(height), max), max }
}

/** The empty launcher's height, held while projects load so the sheet doesn't grow. */
export function useLauncherOpenHeight(): number {
  const { height } = useWindowDimensions()
  return WHERE_ROW_HEIGHT + linesHeight(openLines(height), LARGE_LINE_HEIGHT) + FIELD_AROUND_LINES
}
