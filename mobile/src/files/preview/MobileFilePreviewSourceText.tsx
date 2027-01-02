import { useCallback, useMemo, useState } from 'react'
import { Platform, Text, View, VirtualizedList, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { MobileHighlightedDiffLine } from '../session-documents/mobile-file-syntax'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'
import {
  MobileDiffReviewCharWidthProbe,
  MobileDiffReviewLine,
  mobileCodeRowWidth,
  mobileDiffReviewGutterWidth,
  mobileDiffReviewNumberWidth
} from '../../source-control/review/diff-screen/MobileDiffReviewLine'
import {
  EXPAND_LINE_BUTTON_WIDTH,
  computeExpandedCodeColumns,
  nextExpandedLineLimits
} from '../session-documents/mobile-code-line-display'
import { useCodeLineMetrics } from '../session-documents/use-code-line-metrics'
import { formatPreviewByteLength } from './mobile-file-preview-response'
import {
  createMobileFilePreviewDocument,
  type MobileFilePreviewDocument
} from './mobile-file-preview-syntax'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'
import { PREVIEW_LIST_BOTTOM, usePreviewScroll } from './use-preview-scroll'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'

type PreviewLine = MobileHighlightedDiffLine<MobileDiffLine>

const NO_NOTES: readonly never[] = []
const NO_STALE: ReadonlySet<string> = new Set()
const noop = () => {}
const getPreviewLineCount = (document: MobileFilePreviewDocument): number => document.lineCount
const getPreviewLine = (document: MobileFilePreviewDocument, index: number): PreviewLine =>
  document.getLine(index)
const keyExtractor = (line: PreviewLine): string => String(line.newLineNumber)

/** Source on the diff screen's renderer: a pinned line-number gutter, lines that scroll sideways, the target line tinted. */
export function MobileFilePreviewSourceText({
  relativePath,
  content,
  language,
  truncated,
  byteLength,
  initialLine,
  accessibilityLabel
}: {
  relativePath: string
  content: string
  language?: string
  truncated?: boolean
  byteLength?: number
  initialLine?: number
  accessibilityLabel?: string
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const insets = useSafeAreaInsets()
  const document = useMemo(
    () => createMobileFilePreviewDocument(relativePath, content, language),
    [content, language, relativePath]
  )
  const { charWidth, lineHeight: measuredLineHeight, measure } = useCodeLineMetrics()
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const [expanded, setExpanded] = useState<{
    doc: MobileFilePreviewDocument
    limits: ReadonlyMap<number, number>
  }>(() => ({ doc: document, limits: new Map() }))
  const expandedLimits = expanded.doc === document ? expanded.limits : null
  const expandLine = useCallback(
    (lineIndex: number) =>
      setExpanded((cur) => ({
        doc: document,
        limits: nextExpandedLineLimits(cur.doc === document ? cur.limits : undefined, lineIndex)
      })),
    [document]
  )
  const numberWidth = mobileDiffReviewNumberWidth(String(document.lineCount).length, charWidth)
  const displayColumns = useMemo(
    () =>
      computeExpandedCodeColumns(
        document.maxColumns,
        expandedLimits,
        (index) => document.getLine(index).text
      ),
    [document, expandedLimits]
  )
  const rowFrame = useMemo<ViewStyle>(
    () =>
      Platform.OS === 'web'
        ? {
            minWidth: '100%',
            width: Math.max(
              viewport.width,
              mobileCodeRowWidth(
                mobileDiffReviewGutterWidth(numberWidth, 'file'),
                displayColumns,
                charWidth
              ) + (document.hasLongLines ? EXPAND_LINE_BUTTON_WIDTH : 0)
            )
          }
        : {},
    [charWidth, displayColumns, document.hasLongLines, numberWidth, viewport.width]
  )
  const t = useMobileTranslation()
  const target = initialLine && initialLine <= document.lineCount ? initialLine : null
  // A line past what loaded (a truncated file, or one that shrank since the link) opens at the end, saying so.
  const pastEnd = initialLine !== undefined && initialLine > document.lineCount
  const renderLine = useCallback(
    ({ item: line, index }: { item: PreviewLine; index: number }) => (
      <View style={rowFrame}>
        <MobileDiffReviewLine
          line={line}
          comments={NO_NOTES}
          staleCommentIds={NO_STALE}
          numberWidth={numberWidth}
          selected={line.newLineNumber === target}
          onEditNote={noop}
          lineIndex={index}
          displayLimit={expandedLimits?.get(index)}
          onExpandLine={expandLine}
          variant="file"
        />
      </View>
    ),
    [expandLine, expandedLimits, numberWidth, rowFrame, target]
  )

  const { listRef, highlightRevision, getItemLayout, initialScrollIndex, handleScroll } =
    usePreviewScroll({
      relativePath,
      document,
      initialLine,
      target,
      viewport,
      measuredLineHeight
    })

  const listExtraData = useMemo(
    () => ({ highlightRevision, expandedLimits, numberWidth, rowFrame, target }),
    [expandedLimits, highlightRevision, numberWidth, rowFrame, target]
  )

  return (
    <View style={[styles.scroll, { paddingBottom: insets.bottom }]}>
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
      <MobileDiffReviewCharWidthProbe onMeasure={measure} />
      <VirtualizedList
        ref={listRef}
        data={document}
        extraData={listExtraData}
        getItemCount={getPreviewLineCount}
        getItem={getPreviewLine}
        initialNumToRender={32}
        maxToRenderPerBatch={32}
        windowSize={7}
        removeClippedSubviews={Platform.OS === 'android'}
        onScroll={handleScroll}
        accessibilityLabel={accessibilityLabel}
        style={styles.scroll}
        contentContainerStyle={[styles.codeListContent, { paddingBottom: PREVIEW_LIST_BOTTOM }]}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        initialScrollIndex={initialScrollIndex}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout
          setViewport((current) =>
            current.width === width && current.height === height ? current : { width, height }
          )
        }}
        renderItem={renderLine}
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
