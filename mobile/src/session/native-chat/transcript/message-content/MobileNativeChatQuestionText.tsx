import type { ComponentProps } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { stylesSheet } from '../../../../components/markdown/mobile-markdown-styles'
import { type, typography } from '../../../../theme/mobile-theme'
import { MobileNativeChatMarkdown } from './MobileNativeChatMarkdown'
import { useThemedStyles } from '../../../../theme/themed-styles'

const NO_MARKDOWN_IMAGES = (): null => null

type Props = Pick<
  ComponentProps<typeof MobileNativeChatMarkdown>,
  'content' | 'tone' | 'rangeSelectable' | 'lineBreakStrategyIOS'
> & {
  /** The surface's text size; the markdown scales its own sizes to match. */
  fontSize?: number
  /** The question heads its card: the card's 15/20 title, strong, its Korean words kept whole. */
  title?: boolean
  /** The title at the reader's chat text size, as a factor on its 15/20. */
  textScale?: number
  /** False keeps Markdown images as links instead of auto-loading remote URLs. */
  renderImages?: boolean
  style?: StyleProp<ViewStyle>
}

/** An agent's question wherever chat shows it: chat markdown, so its file paths open like the rest of the chat. */
export function MobileNativeChatQuestionText({
  fontSize = typography.bodySize,
  title = false,
  textScale = 1,
  renderImages = true,
  tone,
  style,
  content,
  rangeSelectable,
  lineBreakStrategyIOS
}: Props): React.JSX.Element {
  const markdownStyles = useThemedStyles(stylesSheet)
  const { paragraph } = markdownStyles
  const size = title ? type.rowTitle.fontSize * textScale : fontSize
  return (
    <View style={style}>
      <MobileNativeChatMarkdown
        content={content}
        rangeSelectable={rangeSelectable}
        lineBreakStrategyIOS={lineBreakStrategyIOS ?? (title ? 'hangul-word' : undefined)}
        tone={title ? 'strong' : tone}
        textScale={size / paragraph.fontSize}
        // The prose's leading scaled to the title's own line height.
        lineSpacing={
          title
            ? (type.rowTitle.lineHeight * textScale) /
              ((paragraph.lineHeight * size) / paragraph.fontSize)
            : undefined
        }
        renderImage={renderImages ? undefined : NO_MARKDOWN_IMAGES}
      />
    </View>
  )
}
