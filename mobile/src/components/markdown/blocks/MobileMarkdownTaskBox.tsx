import { Square, SquareCheck } from 'lucide-react-native'
import { ICON_STROKE } from '../../../ui/icon'
import type { UiColors } from '../../../ui/theme/tokens'

/** A GitHub task's read-only box glyph: brand when done, muted when open. */
export function MobileMarkdownTaskBox({
  checked,
  size,
  colors
}: {
  checked: boolean
  size: number
  colors: UiColors
}): React.JSX.Element {
  return checked ? (
    <SquareCheck size={size} color={colors.brandText} strokeWidth={ICON_STROKE} />
  ) : (
    <Square size={size} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
  )
}
