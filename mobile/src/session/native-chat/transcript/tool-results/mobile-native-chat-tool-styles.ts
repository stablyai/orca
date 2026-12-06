import { StyleSheet } from 'react-native'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import { uiColorsForScheme } from '../../../../ui/theme/use-ui-colors'
import { paperText, TURN_LINE_HEIGHT } from '../messages/mobile-native-chat-message-styles'

/** Tool lines read as turn lines: footnote words and numbers, mono for code. */
export function toolType(fontScale: number) {
  return {
    row: paperText('footnote', fontScale),
    code: paperText('mono', fontScale),
    meta: paperText('footnote', fontScale)
  }
}

/** One tool line's height: an 18 pt line with 7 pt above and below. */
export const TOOL_ROW_HEIGHT = TURN_LINE_HEIGHT

/** A tool line's glyph, centred in the transcript's 24 pt glyph slot. */
export const TOOL_GLYPH_SIZE = 16

const DIFF_GUTTER_PADDING_RIGHT = 6
const DIFF_GUTTER_CHAR_WIDTH_RATIO = 0.62

/** Border-box gutter width: every gutter column, spare one included, plus paddingRight on top. */
export function diffGutterWidth(gutterChars: number, fontSize: number): number {
  return (
    Math.ceil(gutterChars * fontSize * DIFF_GUTTER_CHAR_WIDTH_RATIO) + DIFF_GUTTER_PADDING_RIGHT
  )
}

/** A tool's output box: card fill, hairline edge, radius lg; wraps a scroll view capped at 256. */
export const TOOL_CODE_BOX_CLASS = 'overflow-hidden rounded-lg border-separator bg-card'
export const TOOL_CODE_BOX_EDGE = { borderWidth: StyleSheet.hairlineWidth } as const
/** Bounds long output to a scroll box so it cannot fill the transcript. */
export const TOOL_CODE_SCROLL = { maxHeight: 256, flexGrow: 0 } as const
export const TOOL_CODE_SCROLL_CONTENT = { padding: 8 } as const

// Kept for the task lists and the text-size preview outside the transcript, in Paper values.
export const toolStylesSheet = themedStyleSheet((_colors, scheme) => {
  const colors = uiColorsForScheme(scheme)
  return {
    headerSentence: {
      flexShrink: 1,
      color: colors.mutedForeground
    },
    lineMeta: {
      color: colors.mutedForeground,
      fontVariant: ['tabular-nums']
    },
    caretOpen: {
      transform: [{ rotate: '90deg' }]
    },
    taskCard: {
      gap: 4,
      paddingVertical: 4
    },
    taskHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8
    },
    taskTitle: {
      fontWeight: '500'
    },
    taskList: {
      gap: 4,
      paddingVertical: 4
    },
    taskRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8
    },
    taskIcon: {
      justifyContent: 'center'
    },
    taskText: {
      flexShrink: 1,
      color: colors.mutedForeground
    },
    taskActive: {
      color: colors.foreground,
      fontWeight: '500'
    },
    taskDisclosure: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingVertical: 2
    },
    struck: {
      textDecorationLine: 'line-through'
    }
  }
})
