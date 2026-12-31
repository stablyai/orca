import { memo, type CSSProperties } from 'react'
import { Platform, StyleSheet, Text, type TextStyle } from 'react-native'
import type {
  MobileSyntaxSegment,
  MobileSyntaxTokenKind
} from '../../files/session-documents/mobile-file-syntax'
import { themedStyleSheet, useThemedStyles, type ThemedStyles } from '../../theme/themed-styles'

function toWebSpanStyle(style: TextStyle): CSSProperties {
  const flat = StyleSheet.flatten(style)
  const out: CSSProperties = {}
  if (!flat) {
    return out
  }
  if (typeof flat.color === 'string') {
    out.color = flat.color
  }
  if (typeof flat.backgroundColor === 'string') {
    out.backgroundColor = flat.backgroundColor
  }
  if (typeof flat.borderRadius === 'number') {
    out.borderRadius = flat.borderRadius
  }
  if (flat.fontStyle === 'normal' || flat.fontStyle === 'italic') {
    out.fontStyle = flat.fontStyle
  }
  if (flat.fontWeight !== undefined) {
    out.fontWeight = flat.fontWeight
  }
  return out
}

export const MobileSyntaxSegments = memo(function MobileSyntaxSegments({
  segments,
  changedStyle
}: {
  segments: readonly (MobileSyntaxSegment & { changed?: boolean })[]
  changedStyle?: TextStyle
}) {
  const syntaxTokenStyles = useThemedStyles(syntaxTokenStylesSheet)
  if (Platform.OS === 'web') {
    const webChanged = changedStyle ? toWebSpanStyle(changedStyle) : undefined
    let start = 0
    return (
      <span style={toWebSpanStyle(syntaxTokenStyles.plain)}>
        {segments.map((segment) => {
          const key = start
          start += segment.text.length
          const changed = segment.changed && webChanged
          if (segment.kind === 'plain' && !changed) {
            return segment.text
          }
          const tokenStyle = toWebSpanStyle(syntaxTokenStyles[segment.kind])
          const style: CSSProperties = changed
            ? segment.kind === 'plain'
              ? webChanged
              : { ...tokenStyle, ...webChanged }
            : tokenStyle
          return (
            <span key={`${key}:${segment.kind}`} style={style}>
              {segment.text}
            </span>
          )
        })}
      </span>
    )
  }
  // Keyed by where each run starts in the text, which no two runs share.
  let start = 0
  return (
    <Text style={syntaxTokenStyles.plain}>
      {segments.map((segment) => {
        const key = start
        start += segment.text.length
        if (segment.kind === 'plain' && !(segment.changed && changedStyle)) {
          return segment.text
        }
        return (
          <Text
            key={`${key}:${segment.kind}`}
            style={
              segment.changed && changedStyle
                ? [syntaxTokenStyles[segment.kind], changedStyle]
                : syntaxTokenStyles[segment.kind]
            }
          >
            {segment.text}
          </Text>
        )
      })}
    </Text>
  )
})

const syntaxTokenStylesSheet: ThemedStyles<Record<MobileSyntaxTokenKind, TextStyle>> =
  themedStyleSheet((colors) => ({
    plain: {
      color: colors.textPrimary
    },
    comment: {
      color: colors.syntaxComment
    },
    keyword: {
      color: colors.syntaxKeyword
    },
    string: {
      color: colors.syntaxString
    },
    number: {
      color: colors.syntaxNumber
    },
    type: {
      color: colors.syntaxType
    },
    function: {
      color: colors.syntaxFunction
    },
    variable: {
      color: colors.syntaxVariable
    },
    meta: {
      color: colors.syntaxMeta
    },
    tag: {
      color: colors.syntaxTag
    }
  }))
