import { stylesSheet as markdownStylesSheet } from '../../components/markdown/mobile-markdown-styles'
import {
  nativeChatFontScale,
  useNativeChatTextSettings
} from '../../session/native-chat/preferences/native-chat-text-settings'
import { useThemedStyles } from '../../theme/themed-styles'
import { textStyles } from '../../ui/theme/tokens'

/** An item's comments in Paper's body style, 17/22 at the default chat text size, both scaled by it. */
export function useBotItemProse(): { textScale: number; lineSpacing: number } {
  // The Markdown's own paragraph, which the scale is taken from.
  const { paragraph } = useThemedStyles(markdownStylesSheet)
  const bodyScale = textStyles.body.fontSize / paragraph.fontSize
  return {
    textScale: bodyScale * nativeChatFontScale(useNativeChatTextSettings().size),
    // Markdown multiplies its leading by textScale too, so this keeps 22 at 17 for any size.
    lineSpacing: textStyles.body.lineHeight / (paragraph.lineHeight * bodyScale)
  }
}
