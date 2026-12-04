import { createElement, type ComponentProps } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import { MARKDOWN_LITERAL_TEXT_CLASS } from '../../../../shared/markdown/markdown-parse-bounds'
import * as unkerned from '../native-chat/composer/editor/native-chat-unkerned-runs'
const LITERAL_STYLE = { whiteSpace: 'pre-wrap' } as const
const UNKERNED_STYLE = { ...LITERAL_STYLE, ...unkerned.NATIVE_CHAT_UNKERNED_CSS } as const
export function withMarkdownLiteralText(Span: Components['span'] = 'span') {
  return function MarkdownLiteralText(props: ComponentProps<'span'> & ExtraProps) {
    const { node, children, ...rest } = props
    const classes = node?.properties.className
    if (
      typeof children === 'string' &&
      Array.isArray(classes) &&
      classes.includes(MARKDOWN_LITERAL_TEXT_CLASS)
    ) {
      const style = unkerned.nativeChatTextHasUnkernedRun(children) ? UNKERNED_STYLE : LITERAL_STYLE
      return (
        <span className={MARKDOWN_LITERAL_TEXT_CLASS} dir="auto" style={style}>
          {children}
        </span>
      )
    }
    return typeof Span === 'string'
      ? createElement(Span, rest, children)
      : createElement(Span, props, children)
  }
}
