import { stylesSheet as markdownStylesSheet } from '../../components/markdown/mobile-markdown-styles'
import {
  nativeChatFontScale,
  useNativeChatTextSettings
} from '../../session/native-chat/preferences/native-chat-text-settings'
import { type } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'

/** An item's comments already use the app's body role, so do not shrink them twice. */
export function useBotItemProse(): { textScale: number; lineSpacing: number; fontScale: number } {
  const { paragraph } = useThemedStyles(markdownStylesSheet)
  const settings = useNativeChatTextSettings()
  const bodyScale = type.body.fontSize / paragraph.fontSize
  const fontScale = settings.followAppSize ? 1 : nativeChatFontScale(settings.size)
  return {
    textScale: bodyScale * fontScale,
    // Markdown multiplies its leading by textScale too, so preserve the body role's leading.
    lineSpacing: type.body.lineHeight / (paragraph.lineHeight * bodyScale),
    fontScale
  }
}
