import { useMemo, useRef, useState } from 'react'
import { FlatList, Platform, Text, View, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { MobileHighlightedDiffLine } from '../session-documents/mobile-file-syntax'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'
import {
  MobileDiffReviewCharWidthProbe,
  MobileDiffReviewLine,
  mobileCodeLineColumns,
  mobileCodeRowWidth,
  mobileDiffReviewGutterWidth,
  mobileDiffReviewNumberWidth
} from '../../source-control/review/diff-screen/MobileDiffReviewLine'
import { formatPreviewByteLength } from './mobile-file-preview-response'
import {
  MOBILE_FILE_PREVIEW_LINE_HEIGHT,
  scrollOffsetForPreviewLine
} from './mobile-file-preview-line-column'
import { buildMobileFilePreviewLines } from './mobile-file-preview-syntax'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'

type PreviewLine = MobileHighlightedDiffLine<MobileDiffLine>

const NO_NOTES: readonly never[] = []
const NO_STALE: ReadonlySet<string> = new Set()
const noop = () => {}
// codeListContent's top padding: room above line 1, so it doesn't sit against the bar.
const LIST_TOP = spacing.sm

/** Source on the diff screen's renderer: a pinned line-number gutter, lines that scroll sideways, the target line tinted. */
export function MobileFilePreviewSourceText({
  relativePath,
  content,
  truncated,
  byteLength,
  initialLine
}: {
  relativePath: string
  content: string
  truncated?: boolean
  byteLength?: number
  initialLine?: number
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const insets = useSafeAreaInsets()
  const lines = useMemo(
    () => buildMobileFilePreviewLines(relativePath, content),
    [content, relativePath]
  )
  const [charWidth, setCharWidth] = useState(0)
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const numberWidth = mobileDiffReviewNumberWidth(String(lines.length).length, charWidth)
  const codeColumns = useMemo(
    () => lines.reduce((widest, line) => Math.max(widest, mobileCodeLineColumns(line.text)), 0),
    [lines]
  )
  const rowFrame: ViewStyle =
    Platform.OS === 'web' && charWidth > 0
      ? {
          width: Math.max(
            viewport.width,
            mobileCodeRowWidth(
              mobileDiffReviewGutterWidth(numberWidth, 'file'),
              codeColumns,
              charWidth
            )
          )
        }
      : {}
  const t = useMobileTranslation()
  const target = initialLine && initialLine <= lines.length ? initialLine : null
  // A line past what loaded (a truncated file, or one that shrank since the link) opens at the end, saying so.
  const pastEnd = initialLine !== undefined && initialLine > lines.length
  const bottomPadding = insets.bottom + spacing.xl

  // One jump per file and target, once the list knows its height.
  const listRef = useRef<FlatList<PreviewLine>>(null)
  const revealedRef = useRef<string | null>(null)
  const revealKey = initialLine ? `${relativePath}:${initialLine}` : null
  const reveal = (viewportHeight: number) => {
    if (!revealKey || viewportHeight === 0 || revealedRef.current === revealKey) {
      return
    }
    revealedRef.current = revealKey
    const listEnd = LIST_TOP + lines.length * MOBILE_FILE_PREVIEW_LINE_HEIGHT + bottomPadding
    listRef.current?.scrollToOffset({
      offset: target
        ? scrollOffsetForPreviewLine(target, { topInset: LIST_TOP, viewportHeight })
        : Math.max(0, listEnd - viewportHeight),
      animated: false
    })
  }

  return (
    <View style={styles.scroll}>
      {truncated ? (
        <MobileFilePreviewTruncatedNote byteLength={byteLength ?? content.length} bar />
      ) : null}
      {pastEnd ? (
        <Text style={styles.truncatedBar}>
          {truncated
            ? t(
                'files.filePreviewSourceText.lineNotLoaded',
                "Line {{line}} isn't in the loaded part. Showing the end.",
                { line: initialLine }
              )
            : t(
                'files.filePreviewSourceText.linePastEnd',
                'Line {{line}} is past the end of the file. Showing the end.',
                { line: initialLine }
              )}
        </Text>
      ) : null}
      <MobileDiffReviewCharWidthProbe onCharWidth={setCharWidth} />
      <FlatList<PreviewLine>
        ref={listRef}
        data={lines}
        style={styles.scroll}
        contentContainerStyle={[styles.codeListContent, { paddingBottom: bottomPadding }]}
        keyExtractor={(line) => String(line.newLineNumber)}
        getItemLayout={(_data, index) => ({
          length: MOBILE_FILE_PREVIEW_LINE_HEIGHT,
          offset: LIST_TOP + index * MOBILE_FILE_PREVIEW_LINE_HEIGHT,
          index
        })}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout
          setViewport({ width, height })
          reveal(height)
        }}
        renderItem={({ item: line }) => (
          <View style={rowFrame}>
            <MobileDiffReviewLine
              line={line}
              comments={NO_NOTES}
              staleCommentIds={NO_STALE}
              numberWidth={numberWidth}
              selected={line.newLineNumber === target}
              onEditNote={noop}
              variant="file"
            />
          </View>
        )}
      />
    </View>
  )
}

export function MobileFilePreviewTruncatedNote({
  byteLength,
  bar = false
}: {
  byteLength: number
  /** Above the code list, on the page's edge instead of inside a padded scroll. */
  bar?: boolean
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  return (
    <Text style={bar ? styles.truncatedBar : styles.truncatedNote}>
      {t('files.filePreviewSourceText.truncatedNote', 'Preview truncated. File size: {{size}}.', {
        size: formatPreviewByteLength(byteLength, t, locale)
      })}
    </Text>
  )
}
