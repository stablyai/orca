import { stylesSheet as markdownStylesSheet } from '../../components/markdown/mobile-markdown-styles'
import { type } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'

/** An item's comments set at the body role, 15/22, like the page's other reading text. */
export function useBotItemProse(): { textScale: number; lineSpacing: number } {
  const { paragraph } = useThemedStyles(markdownStylesSheet)
  const textScale = type.body.fontSize / paragraph.fontSize
  return { textScale, lineSpacing: type.body.lineHeight / (paragraph.lineHeight * textScale) }
}
