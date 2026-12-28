import { useWindowDimensions } from 'react-native'
import {
  COMPOSER_CONTROL_SIZE,
  COMPOSER_LINE_HEIGHT,
  linesHeight,
  MESSAGE_PADDING_VERTICAL
} from '../../components/composer-input/composer-input-styles'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useWindowBottomKeyboardHeight } from '../../platform/keyboard/use-window-bottom-keyboard-height'
import { spacing } from '../../theme/mobile-theme'

/** On a phone held sideways the keyboard would cover where the task goes. */
export const MIN_ROOMY_HEIGHT = 430
/** The project row with its rule and the gap under it. */
export const WHERE_ROW_HEIGHT = 44 + spacing.xs + spacing.md
const OPEN_SHARE = 0.24
const SIDEWAYS_LINES = 2
// The grabber, the toolbar under the text, the sheet's own bottom inset, and the gap it keeps above.
const AROUND_TEXT =
  25 + 2 * MESSAGE_PADDING_VERTICAL + spacing.sm + COMPOSER_CONTROL_SIZE + 2 * spacing.lg

const openLines = (windowHeight: number) =>
  windowHeight < MIN_ROOMY_HEIGHT
    ? SIDEWAYS_LINES
    : Math.floor((windowHeight * OPEN_SHARE) / COMPOSER_LINE_HEIGHT)

/** Room to write by default, growing or giving way so the toolbar stays above the keyboard. */
export function useLauncherTextLines(aroundText: number): { min: number; max: number } {
  const { height } = useWindowDimensions()
  const { top, bottom } = useWindowSafeAreaInsets()
  const covered = top + Math.max(bottom, useWindowBottomKeyboardHeight(bottom))
  const free = height - covered - AROUND_TEXT - aroundText
  const max = Math.max(1, Math.floor(free / COMPOSER_LINE_HEIGHT))
  return { min: Math.min(openLines(height), max), max }
}

/** The empty launcher's height, held while projects load so the sheet doesn't grow. */
export function useLauncherOpenHeight(): number {
  const { height } = useWindowDimensions()
  return WHERE_ROW_HEIGHT + linesHeight(openLines(height)) + spacing.sm + COMPOSER_CONTROL_SIZE
}
