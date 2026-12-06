import { Text, type TextStyle } from 'react-native'
import type {
  MobileSyntaxSegment,
  MobileSyntaxTokenKind
} from '../../files/session-documents/mobile-file-syntax'
import { themedStyleSheet, useThemedStyles, type ThemedStyles } from '../../theme/themed-styles'
import { uiColorsForScheme } from '../../ui/theme/use-ui-colors'

export function MobileSyntaxSegments({
  segments,
  changedStyle
}: {
  segments: (MobileSyntaxSegment & { changed?: boolean })[]
  changedStyle?: TextStyle
}) {
  const syntaxTokenStyles = useThemedStyles(syntaxTokenStylesSheet)
  // Keyed by where each run starts in the text, which no two runs share.
  let start = 0
  return (
    <>
      {segments.map((segment) => {
        const key = start
        start += segment.text.length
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
    </>
  )
}

// Syntax colours are domain colours; plain text is Paper's foreground.
const syntaxTokenStylesSheet: ThemedStyles<Record<MobileSyntaxTokenKind, TextStyle>> =
  themedStyleSheet((colors, scheme) => ({
    plain: {
      color: uiColorsForScheme(scheme).foreground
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
