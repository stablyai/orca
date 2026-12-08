import { stylesSheet as markdownStylesSheet } from '../../components/markdown/mobile-markdown-styles'
import {
  nativeChatFontScale,
  useNativeChatTextSettings
} from '../../session/native-chat/preferences/native-chat-text-settings'
import { type } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'

/** An item's comments at the body role, 15/22 at the default chat text size, both scaled by it. */
export function useBotItemProse(): { textScale: number; lineSpacing: number } {
  const { paragraph } = useThemedStyles(markdownStylesSheet)
  const bodyScale = type.body.fontSize / paragraph.fontSize
  return {
    textScale: bodyScale * nativeChatFontScale(useNativeChatTextSettings().size),
    // Markdown multiplies its leading by textScale too, so this keeps 22 at 15 for any size.
    lineSpacing: type.body.lineHeight / (paragraph.lineHeight * bodyScale)
  }
}
