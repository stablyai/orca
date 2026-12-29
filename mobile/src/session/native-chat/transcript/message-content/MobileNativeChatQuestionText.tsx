import type { ComponentProps } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { stylesSheet } from '../../../../components/markdown/mobile-markdown-styles'
import { type, typography } from '../../../../theme/mobile-theme'
import { MobileNativeChatMarkdown } from './MobileNativeChatMarkdown'
import { useThemedStyles } from '../../../../theme/themed-styles'

const NO_MARKDOWN_IMAGES = (): null => null

type Props = Pick<
  ComponentProps<typeof MobileNativeChatMarkdown>,
  'content' | 'tone' | 'rangeSelectable' | 'renderVisual'
> & {
  /** The surface's text size; the markdown scales its own sizes to match. */
  fontSize?: number
  /** The question heads its card: the card's 15/20 title, strong. */
  title?: boolean
  /** False keeps Markdown images as links instead of auto-loading remote URLs. */
  renderImages?: boolean
  style?: StyleProp<ViewStyle>
}

/** An agent's question wherever chat shows it: chat markdown, so its file paths open like the rest of the chat. */
export function MobileNativeChatQuestionText({
  fontSize = typography.bodySize,
  title = false,
  renderImages = true,
  tone,
  style,
  content,
  rangeSelectable,
  renderVisual
}: Props): React.JSX.Element {
  const markdownStyles = useThemedStyles(stylesSheet)
  const { paragraph } = markdownStyles
  const size = title ? type.rowTitle.fontSize : fontSize
  return (
    <View style={style}>
      <MobileNativeChatMarkdown
        content={content}
        rangeSelectable={rangeSelectable}
        tone={title ? 'strong' : tone}
        textScale={size / paragraph.fontSize}
        // The prose's leading scaled to the title's own line height.
        lineSpacing={
          title
            ? type.rowTitle.lineHeight / ((paragraph.lineHeight * size) / paragraph.fontSize)
            : undefined
        }
        renderImage={renderImages ? undefined : NO_MARKDOWN_IMAGES}
        renderVisual={renderVisual}
      />
    </View>
  )
}
