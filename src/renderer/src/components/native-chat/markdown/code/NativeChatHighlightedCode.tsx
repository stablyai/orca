import { memo, type CSSProperties } from 'react'
import { useHighlightedSyntax } from '@/lib/syntax-highlighting/use-highlighted-syntax'
import type { SyntaxLine } from '@/lib/syntax-highlighting/incremental-syntax-tokenizer'
import {
  SYNTAX_FONT_STYLE,
  type SyntaxTheme,
  type SyntaxToken
} from '@/lib/syntax-highlighting/syntax-highlighter'

function tokenStyle(token: SyntaxToken): CSSProperties {
  const style: CSSProperties = token.color ? { color: token.color } : {}
  const { fontStyle } = token
  if (fontStyle) {
    if (fontStyle & SYNTAX_FONT_STYLE.italic) {
      style.fontStyle = 'italic'
    }
    if (fontStyle & SYNTAX_FONT_STYLE.bold) {
      style.fontWeight = 'bold'
    }
    const underline = Boolean(fontStyle & SYNTAX_FONT_STYLE.underline)
    const strikethrough = Boolean(fontStyle & SYNTAX_FONT_STYLE.strikethrough)
    if (underline || strikethrough) {
      style.textDecorationLine =
        underline && strikethrough
          ? 'underline line-through'
          : underline
            ? 'underline'
            : 'line-through'
    }
  }
  return style
}

const HighlightedLine = memo(function HighlightedLine({ line }: { line: SyntaxLine }) {
  return (
    <>
      {line.tokens.map((token) =>
        token.content.trim() && (token.color || token.fontStyle) ? (
          <span key={token.offset} style={tokenStyle(token)}>
            {token.content}
          </span>
        ) : (
          token.content
        )
      )}
      {line.ending}
    </>
  )
})

/** Colors `code` in place; its text is unchanged, so layout and copy match the plain fallback. */
export const NativeChatHighlightedCode = memo(function NativeChatHighlightedCode({
  code,
  language,
  theme,
  streaming = false
}: {
  code: string
  language: string
  theme?: SyntaxTheme
  streaming?: boolean
}): React.ReactNode {
  const progress = useHighlightedSyntax(code, language, streaming, theme)
  if (!progress) {
    return code
  }
  return (
    <>
      {progress.lines.map((line) => (
        <HighlightedLine key={line.start} line={line} />
      ))}
      {code.slice(progress.highlightedLength)}
    </>
  )
})
