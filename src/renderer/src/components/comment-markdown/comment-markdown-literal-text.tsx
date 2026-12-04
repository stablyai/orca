import { createElement, type ComponentProps } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import { MARKDOWN_LITERAL_TEXT_CLASS } from '../../../../shared/markdown/markdown-parse-bounds'
import {
  NATIVE_CHAT_UNKERNED_CSS,
  nativeChatTextHasUnkernedRun
} from '../native-chat/composer/editor/native-chat-unkerned-runs'

export function withMarkdownLiteralText(Span: Components['span'] = 'span') {
  return function MarkdownLiteralText({
    node,
    children,
    ...props
  }: ComponentProps<'span'> & ExtraProps) {
    const classes = node?.properties.className
    if (
      typeof children === 'string' &&
      Array.isArray(classes) &&
      classes.includes(MARKDOWN_LITERAL_TEXT_CLASS)
    ) {
      const style = nativeChatTextHasUnkernedRun(children)
        ? { whiteSpace: 'pre-wrap' as const, ...NATIVE_CHAT_UNKERNED_CSS }
        : { whiteSpace: 'pre-wrap' as const }
      return (
        <span className={MARKDOWN_LITERAL_TEXT_CLASS} dir="auto" style={style}>
          {children}
        </span>
      )
    }
    return typeof Span === 'string'
      ? createElement(Span, props, children)
      : createElement(Span, { ...props, node }, children)
  }
}
