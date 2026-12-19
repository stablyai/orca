import { memo, useMemo } from 'react'
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native'
import { MessageSquare } from 'lucide-react-native'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { NO_NEWLINE_NOTE, type MobileDiffLine } from '../diff-state/mobile-diff-lines'
import type { MobileHighlightedDiffLine } from '../../../files/session-documents/mobile-file-syntax'
import {
  EXPAND_LINE_BUTTON_WIDTH,
  MAX_MOBILE_CODE_LINE_COLUMNS,
  MAX_MOBILE_CODE_LINE_DISPLAY_CHARS,
  MAX_MOBILE_CODE_LINE_EXPANDED_CHARS,
  TRUNCATED_LINE_SUFFIX,
  clipMobileCodeLineSegments,
  mobileCodeLinePrefixBudget
} from '../../../files/session-documents/mobile-code-line-display'
import { mobileDiffLineNumber, mobileDiffLinePrefix } from '../diff-state/mobile-diff-format'
import { spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileSyntaxSegments } from '../../../components/code-presentation/MobileSyntaxSegments'

// Each pickable line row carries this id, so a drag finds the row under the finger in the page itself.
export const DIFF_LINE_ID_PREFIX = 'orca-review-diff-line-'

type Props = {
  line: MobileHighlightedDiffLine<MobileDiffLine>
  comments: readonly DiffComment[]
  staleCommentIds: ReadonlySet<string>
  /** Part of the picked lines. */
  selected?: boolean
  /** Fits the file's longest line number, so every row's gutter lines up. */
  numberWidth: number
  /** Absent where lines take no notes, e.g. a past commit's files. */
  onSelectLine?: (lineNumber: number) => void
  onEditNote: (comment: DiffComment) => void
  /** Parent-owned character cap for this line so expansion survives virtualization and keeps rowFrame in sync. */
  lineIndex?: number
  displayLimit?: number
  onExpandLine?: (lineIndex: number) => void
  /** 'file' draws a whole file's line: no +/− cell, and its code can be selected. */
  variant?: 'diff' | 'file'
}

function withNoNewlineNote(label: string, line: MobileDiffLine): string {
  return line.noNewline ? `${label}, ${NO_NEWLINE_NOTE}` : label
}

function accessibilityLabelForLine(
  line: MobileDiffLine,
  t: Translate,
  variant: 'diff' | 'file',
  displayLimit: number
): string {
  return withNoNewlineNote(baseAccessibilityLabelForLine(line, t, variant, displayLimit), line)
}

function baseAccessibilityLabelForLine(
  line: MobileDiffLine,
  t: Translate,
  variant: 'diff' | 'file',
  displayLimit: number
): string {
  const number = mobileDiffLineNumber(line)
  if (variant === 'file') {
    const { end } = mobileCodeLinePrefixBudget(line.text, displayLimit, displayLimit)
    const text =
      end < line.text.length ? `${line.text.slice(0, end)}${TRUNCATED_LINE_SUFFIX}` : line.text
    return t('components.diffReviewLine.fileLine', 'Line {{number}}, {{text}}', {
      number,
      text
    })
  }
  if (line.kind === 'add') {
    return number
      ? t('components.diffReviewLine.addedLineNumber', 'Added line {{number}}', { number })
      : t('components.diffReviewLine.addedLine', 'Added line')
  }
  if (line.kind === 'delete') {
    return number
      ? t('components.diffReviewLine.deletedLineNumber', 'Deleted line {{number}}', { number })
      : t('components.diffReviewLine.deletedLine', 'Deleted line')
  }
  return number
    ? t('components.diffReviewLine.contextLineNumber', 'Context line {{number}}', { number })
    : t('components.diffReviewLine.contextLine', 'Context line')
}

function canCommentOnLine(line: MobileDiffLine): boolean {
  return line.kind !== 'delete' && line.newLineNumber !== undefined
}

export const MobileDiffReviewLine = memo(function MobileDiffReviewLine({
  line,
  comments,
  staleCommentIds,
  selected = false,
  numberWidth,
  onSelectLine,
  onEditNote,
  lineIndex,
  displayLimit = MAX_MOBILE_CODE_LINE_DISPLAY_CHARS,
  onExpandLine,
  variant = 'diff'
}: Props) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const lineNumber = mobileDiffLineNumber(line)
  const canComment = onSelectLine !== undefined && canCommentOnLine(line)
  const { segments: displaySegments, truncated: lineTruncated } = useMemo(
    () => clipMobileCodeLineSegments(line.text, line.segments, displayLimit),
    [displayLimit, line.segments, line.text]
  )
  const canExpand =
    lineTruncated &&
    displayLimit < MAX_MOBILE_CODE_LINE_EXPANDED_CHARS &&
    onExpandLine !== undefined &&
    lineIndex !== undefined
  const showTrailingTruncated =
    lineTruncated && onExpandLine !== undefined && lineIndex !== undefined
  const ground = [
    line.kind === 'add' && styles.addedRow,
    line.kind === 'delete' && styles.deletedRow,
    selected && styles.selectedRow
  ]

  return (
    <View
      style={[styles.row, ...ground]}
      accessible
      accessibilityLabel={accessibilityLabelForLine(line, t, variant, displayLimit)}
      {...(canComment && line.newLineNumber !== undefined
        ? { nativeID: `${DIFF_LINE_ID_PREFIX}${line.newLineNumber}` }
        : {})}
    >
      {/* Pinned while the file scrolls sideways, so it repaints the row's tint over an opaque ground. */}
      <View style={[styles.pinned, styles.pinnedLeft]}>
        <View style={[styles.gutter, ...ground]}>
          <Text
            style={[
              styles.lineNumber,
              { width: numberWidth },
              line.kind === 'add' && styles.addedNumber,
              line.kind === 'delete' && styles.deletedNumber
            ]}
          >
            {lineNumber ? String(lineNumber) : ''}
          </Text>
          {variant === 'diff' ? (
            <Text
              style={[
                styles.sign,
                line.kind === 'add' && styles.addedSign,
                line.kind === 'delete' && styles.deletedSign
              ]}
            >
              {mobileDiffLinePrefix(line.kind)}
            </Text>
          ) : null}
        </View>
      </View>
      <Pressable
        style={({ pressed }) => [styles.code, pressed && canComment && styles.codePressed]}
        disabled={!canComment}
        onPress={() => {
          if (canComment && line.newLineNumber !== undefined) {
            onSelectLine?.(line.newLineNumber)
          }
        }}
        accessibilityRole={canComment ? 'button' : 'text'}
        accessibilityState={canComment ? { selected } : undefined}
        accessibilityLabel={
          canComment && line.newLineNumber !== undefined
            ? withNoNewlineNote(
                t('components.diffReviewLine.selectLine', 'Select line {{number}}', {
                  number: line.newLineNumber
                }),
                line
              )
            : accessibilityLabelForLine(line, t, variant, displayLimit)
        }
      >
        <Text style={styles.codeText} selectable={variant === 'file'}>
          <MobileSyntaxSegments segments={displaySegments} />
          {line.noNewline ? (
            <Text style={styles.noNewlineNote}> {NO_NEWLINE_NOTE}</Text>
          ) : null}
        </Text>
      </Pressable>
      {showTrailingTruncated || comments.length > 0 ? (
        <View style={[styles.pinned, styles.pinnedRight]}>
          <View style={[styles.trailingPinned, ...ground]}>
            {showTrailingTruncated ? (
              <Pressable
                style={({ pressed }) => [
                  styles.expandButton,
                  pressed && canExpand && styles.noteButtonPressed
                ]}
                disabled={!canExpand}
                onPress={() => canExpand && onExpandLine(lineIndex)}
                accessibilityRole={canExpand ? 'button' : 'text'}
                accessibilityLabel={
                  canExpand
                    ? t('pullRequest.tab.showMore', 'Show more')
                    : t(
                        'components.diffReviewBody.diffTruncated',
                        'Diff truncated for mobile preview.'
                      )
                }
              >
                <Text style={styles.expandText}>{TRUNCATED_LINE_SUFFIX}</Text>
              </Pressable>
            ) : null}
            {comments.length > 0 ? (
              <View style={styles.notes}>
                {comments.map((comment) => (
                  <Pressable
                    key={comment.id}
                    style={({ pressed }) => [
                      styles.noteButton,
                      pressed && styles.noteButtonPressed
                    ]}
                    onPress={() => onEditNote(comment)}
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      'components.diffReviewLine.editNoteOnLine',
                      'Edit note on line {{number}}',
                      {
                        number: comment.lineNumber
                      }
                    )}
                  >
                    <MessageSquare
                      size={13}
                      color={
                        staleCommentIds.has(comment.id) ? colors.statusAmber : colors.textSecondary
                      }
                      strokeWidth={2}
                    />
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  )
})

/** Renders one code line's worth of a known string, so the list can size its columns and scaled row height to the code font. */
export function MobileDiffReviewCharWidthProbe({
  onCharWidth,
  onLineHeight
}: {
  onCharWidth: (width: number) => void
  onLineHeight?: (height: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Text
      aria-hidden
      // On web, RN Web turns numberOfLines={1} into maxWidth: 100%, which would clamp the 100-char probe to viewport width.
      {...(Platform.OS === 'web' ? {} : { numberOfLines: 1 })}
      style={[styles.codeText, styles.probe]}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout
        onCharWidth(width / PROBE_TEXT.length)
        if (height > 0) {
          onLineHeight?.(height)
        }
      }}
    >
      {PROBE_TEXT}
    </Text>
  )
}

const PROBE_TEXT = '0'.repeat(100)
const SIGN_WIDTH = 14
// Room either side of the line number.
const NUMBER_PADDING = 12
// The code starts clear of the pinned gutter's edge, so a sideways scroll never slides it under the numbers.
const CODE_START_PADDING = spacing.xs
const CODE_END_PADDING = 10

export function mobileDiffReviewGutterWidth(
  numberWidth: number,
  variant: 'diff' | 'file' = 'diff'
): number {
  return numberWidth + (variant === 'diff' ? SIGN_WIDTH : 0) + StyleSheet.hairlineWidth
}

export function mobileCodeLineColumns(
  text: string,
  maxColumns = MAX_MOBILE_CODE_LINE_COLUMNS
): number {
  return mobileCodeLinePrefixBudget(text, text.length, maxColumns).columns
}

/** How wide a row must be to hold the longest line, so every row scrolls sideways together. */
export function mobileCodeRowWidth(gutterWidth: number, codeColumns: number, charWidth: number) {
  return Math.ceil(gutterWidth + CODE_START_PADDING + codeColumns * charWidth + CODE_END_PADDING)
}

export function mobileDiffReviewNumberWidth(digits: number, charWidth: number): number {
  return Math.ceil(digits * charWidth + NUMBER_PADDING)
}

// The page lets long lines run and the file scroll sideways under pinned cells (Kelvin's choice over wrapping).
const webPinned: ViewStyle =
  Platform.OS === 'web'
    ? {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web renders CSS sticky; this branch never reaches native.
        position: 'sticky' as ViewStyle['position'],
        zIndex: 1
      }
    : {}

// Use 18px lineHeight alone without padding/minHeight to match desktop diff density (STA-1239).
const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'stretch'
  },
  addedRow: {
    backgroundColor: colors.diffAddedBg
  },
  deletedRow: {
    backgroundColor: colors.diffDeletedBg
  },
  // The same blue tint the composer gives a picked skill.
  selectedRow: {
    backgroundColor: colors.skillTokenSurface
  },
  pinned: {
    ...webPinned,
    backgroundColor: colors.bgBase
  },
  pinnedLeft: {
    left: 0
  },
  pinnedRight: {
    right: 0
  },
  // A hairline marks where the pinned column ends and the sliding code begins.
  gutter: {
    flex: 1,
    flexDirection: 'row',
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.separator
  },
  lineNumber: {
    paddingRight: 6,
    textAlign: 'right',
    color: colors.diffLineNumber,
    ...type.codeDense
  },
  addedNumber: {
    color: colors.textPrimary,
    backgroundColor: colors.diffAddedGutter
  },
  deletedNumber: {
    color: colors.textPrimary,
    backgroundColor: colors.diffDeletedGutter
  },
  sign: {
    width: SIGN_WIDTH,
    textAlign: 'center',
    color: colors.diffLineNumber,
    ...type.codeDense
  },
  addedSign: {
    color: colors.diffAddedSign
  },
  deletedSign: {
    color: colors.diffDeletedSign
  },
  code: {
    flex: 1,
    minWidth: 0,
    paddingLeft: CODE_START_PADDING,
    paddingRight: CODE_END_PADDING
  },
  trailingPinned: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'stretch'
  },
  expandButton: {
    width: EXPAND_LINE_BUTTON_WIDTH,
    alignItems: 'center',
    justifyContent: 'center'
  },
  expandText: {
    ...type.codeDense,
    color: colors.syntaxComment
  },
  codePressed: {
    backgroundColor: colors.translucentFill
  },
  codeText: {
    ...(Platform.OS === 'web' ? { whiteSpace: 'pre' as const } : {}),
    ...type.codeDense,
    color: colors.textPrimary
  },
  noNewlineNote: {
    color: colors.syntaxComment
  },
  probe: {
    position: 'absolute',
    opacity: 0
  },
  notes: {
    width: 40,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2
  },
  noteButton: {
    minWidth: 32,
    minHeight: 28,
    alignItems: 'center',
    justifyContent: 'center'
  },
  noteButtonPressed: {
    opacity: 0.72
  }
}))
