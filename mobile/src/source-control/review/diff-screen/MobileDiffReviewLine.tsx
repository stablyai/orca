import { memo } from 'react'
import { Platform, StyleSheet, type TextStyle, type ViewStyle } from 'react-native'
import { MessageSquare } from 'lucide-react-native'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import type { MobileDiffLine } from '../diff-state/mobile-diff-lines'
import type { MobileHighlightedDiffLine } from '../../../files/session-documents/mobile-file-syntax'
import { mobileDiffLineNumber, mobileDiffLinePrefix } from '../diff-state/mobile-diff-format'
import type { MobilePalette } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileSyntaxSegments } from '../../../components/code-presentation/MobileSyntaxSegments'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { cn, MotionSurface, Pressable, Text, View } from '../../../ui/primitives'
import { Icon } from '../../../ui/icon'
import { pressScaleStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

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
  /** 'file' draws a whole file's line: no +/− cell, and its code can be selected. */
  variant?: 'diff' | 'file'
}

function accessibilityLabelForLine(
  line: MobileDiffLine,
  t: Translate,
  variant: 'diff' | 'file'
): string {
  const number = mobileDiffLineNumber(line)
  if (variant === 'file') {
    return t('components.diffReviewLine.fileLine', 'Line {{number}}, {{text}}', {
      number,
      text: line.text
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
  variant = 'diff'
}: Props) {
  const t = useMobileTranslation()
  const domain = diffDomainStyles(useMobileColors())
  const ui = useUiColors()
  const reduceMotion = useReduceMotion()
  const lineNumber = mobileDiffLineNumber(line)
  const canComment = onSelectLine !== undefined && canCommentOnLine(line)
  const changed = line.kind === 'add' || line.kind === 'delete'
  // A picked line takes brand-subtle; otherwise added and deleted rows keep GitHub's grounds.
  const groundClass = selected ? 'bg-brand-subtle' : undefined
  const groundStyle = selected
    ? undefined
    : line.kind === 'add'
      ? domain.addedRow
      : line.kind === 'delete'
        ? domain.deletedRow
        : undefined

  return (
    <View
      className={cn('flex-row items-stretch', groundClass)}
      style={groundStyle}
      accessible
      accessibilityLabel={accessibilityLabelForLine(line, t, variant)}
      {...(canComment && line.newLineNumber !== undefined
        ? { nativeID: `${DIFF_LINE_ID_PREFIX}${line.newLineNumber}` }
        : {})}
    >
      {/* Pinned while the file scrolls sideways, so it repaints the row's tint over an opaque ground. */}
      <View className="left-0 bg-background" style={WEB_PINNED}>
        {/* A hairline marks where the pinned column ends and the sliding code begins. */}
        <View
          className={cn('flex-1 flex-row border-separator', groundClass)}
          style={groundStyle ? [groundStyle, GUTTER_EDGE] : GUTTER_EDGE}
        >
          <Text
            className={cn(
              'pr-1.5 text-right font-mono text-footnote',
              changed && 'text-foreground'
            )}
            style={[
              { width: numberWidth },
              line.kind === 'add'
                ? domain.addedNumber
                : line.kind === 'delete'
                  ? domain.deletedNumber
                  : domain.lineNumber
            ]}
          >
            {lineNumber ? String(lineNumber) : ''}
          </Text>
          {variant === 'diff' ? (
            <Text
              className="w-3.5 text-center font-mono text-footnote"
              style={
                line.kind === 'add'
                  ? domain.addedSign
                  : line.kind === 'delete'
                    ? domain.deletedSign
                    : domain.lineNumber
              }
            >
              {mobileDiffLinePrefix(line.kind)}
            </Text>
          ) : null}
        </View>
      </View>
      <Pressable
        className="min-w-0 flex-1"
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
            ? t('components.diffReviewLine.selectLine', 'Select line {{number}}', {
                number: line.newLineNumber
              })
            : accessibilityLabelForLine(line, t, variant)
        }
      >
        {({ pressed }) => (
          <View
            className="flex-1 pr-2.5 pl-1"
            style={pressed && canComment ? { backgroundColor: ui.fillPressed } : undefined}
          >
            <Text
              className="font-mono text-footnote text-foreground"
              style={CODE_TEXT}
              selectable={variant === 'file'}
            >
              <MobileSyntaxSegments segments={line.segments} />
            </Text>
          </View>
        )}
      </Pressable>
      {comments.length > 0 ? (
        <View className="right-0 bg-background" style={WEB_PINNED}>
          <View
            className={cn('w-10 flex-1 items-center justify-center gap-0.5', groundClass)}
            style={groundStyle}
          >
            {comments.map((comment) => (
              <Pressable
                key={comment.id}
                className="min-h-7 min-w-8 items-center justify-center"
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
                {({ pressed }) => (
                  <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
                    <Icon
                      icon={MessageSquare}
                      size={16}
                      color={staleCommentIds.has(comment.id) ? ui.warningText : ui.mutedForeground}
                    />
                  </MotionSurface>
                )}
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  )
})

/** Renders one code line's worth of a known string, so the list can size its columns to the code font. */
export function MobileDiffReviewCharWidthProbe({
  onCharWidth
}: {
  onCharWidth: (width: number) => void
}) {
  return (
    <Text
      aria-hidden
      className="absolute font-mono text-footnote opacity-0"
      style={CODE_TEXT}
      onLayout={(event) => onCharWidth(event.nativeEvent.layout.width / PROBE_TEXT.length)}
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
const CODE_START_PADDING = 4
const CODE_END_PADDING = 10
// The page's default tab-size, so a tabbed line's width matches what it draws.
const TAB_COLUMNS = 8

export function mobileDiffReviewGutterWidth(
  numberWidth: number,
  variant: 'diff' | 'file' = 'diff'
): number {
  return numberWidth + (variant === 'diff' ? SIGN_WIDTH : 0) + StyleSheet.hairlineWidth
}

export function mobileCodeLineColumns(text: string): number {
  let columns = 0
  for (const char of text) {
    columns = char === '\t' ? (Math.floor(columns / TAB_COLUMNS) + 1) * TAB_COLUMNS : columns + 1
  }
  return columns
}

/** How wide a row must be to hold the longest line, so every row scrolls sideways together. */
export function mobileCodeRowWidth(gutterWidth: number, codeColumns: number, charWidth: number) {
  return Math.ceil(gutterWidth + CODE_START_PADDING + codeColumns * charWidth + CODE_END_PADDING)
}

export function mobileDiffReviewNumberWidth(digits: number, charWidth: number): number {
  return Math.ceil(digits * charWidth + NUMBER_PADDING)
}

// The page lets long lines run and the file scroll sideways under pinned cells (Kelvin's choice over wrapping).
const WEB_PINNED: ViewStyle =
  Platform.OS === 'web'
    ? {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web renders CSS sticky; this branch never reaches native.
        position: 'sticky' as ViewStyle['position'],
        zIndex: 1
      }
    : {}

// Long lines run on one line on the page; native Text never wraps a row narrower than its code.
const CODE_TEXT: TextStyle | undefined =
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web reads CSS white-space; this branch never reaches native.
  Platform.OS === 'web' ? ({ whiteSpace: 'pre' } as TextStyle) : undefined

const GUTTER_EDGE: ViewStyle = { borderRightWidth: StyleSheet.hairlineWidth }

// GitHub's diff palette (domain colours Paper doesn't cover), built once per scheme.
const DOMAIN_STYLES = new WeakMap<MobilePalette, ReturnType<typeof buildDiffDomainStyles>>()

function buildDiffDomainStyles(colors: MobilePalette) {
  return {
    addedRow: { backgroundColor: colors.diffAddedBg },
    deletedRow: { backgroundColor: colors.diffDeletedBg },
    lineNumber: { color: colors.diffLineNumber },
    addedNumber: { backgroundColor: colors.diffAddedGutter },
    deletedNumber: { backgroundColor: colors.diffDeletedGutter },
    addedSign: { color: colors.diffAddedSign },
    deletedSign: { color: colors.diffDeletedSign }
  } satisfies Record<string, ViewStyle | TextStyle>
}

function diffDomainStyles(colors: MobilePalette) {
  let built = DOMAIN_STYLES.get(colors)
  if (built === undefined) {
    built = buildDiffDomainStyles(colors)
    DOMAIN_STYLES.set(colors, built)
  }
  return built
}
