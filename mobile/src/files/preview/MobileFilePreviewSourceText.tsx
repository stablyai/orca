import { useMemo, useRef, useState } from 'react'
import {
  Platform,
  VirtualizedList,
  type ViewStyle,
  type VirtualizedListInstance
} from 'react-native'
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
import { formatPreviewByteLength } from './mobile-file-preview-response'
import {
  MOBILE_FILE_PREVIEW_LINE_HEIGHT,
  scrollOffsetForPreviewLine
} from './mobile-file-preview-line-column'
import {
  createMobileFilePreviewDocument,
  type MobileFilePreviewDocument
} from './mobile-file-preview-syntax'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'

type PreviewLine = MobileHighlightedDiffLine<MobileDiffLine>

const NO_NOTES: readonly never[] = []
const NO_STALE: ReadonlySet<string> = new Set()
const noop = () => {}
const getPreviewLineCount = (document: MobileFilePreviewDocument): number => document.lineCount
const getPreviewLine = (document: MobileFilePreviewDocument, index: number): PreviewLine =>
  document.getLine(index)
// Room above line 1, so it doesn't sit against the bar; getItemLayout offsets rows by it.
const LIST_TOP = 8
// Rows run as wide as the longest line and scroll sideways together under the pinned gutter, as on the diff screen.
const LIST_CONTENT = {
  paddingTop: LIST_TOP,
  ...(Platform.OS === 'web' ? { overflowX: 'auto' as const } : {})
}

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
  const insets = useSafeAreaInsets()
  const document = useMemo(
    () => createMobileFilePreviewDocument(relativePath, content),
    [content, relativePath]
  )
  const [charWidth, setCharWidth] = useState(0)
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const numberWidth = mobileDiffReviewNumberWidth(String(document.lineCount).length, charWidth)
  const rowFrame: ViewStyle =
    Platform.OS === 'web' && charWidth > 0
      ? {
          width: Math.max(
            viewport.width,
            mobileCodeRowWidth(
              mobileDiffReviewGutterWidth(numberWidth, 'file'),
              document.maxColumns,
              charWidth
            )
          )
        }
      : {}
  const t = useMobileTranslation()
  const target = initialLine && initialLine <= document.lineCount ? initialLine : null
  // A line past what loaded (a truncated file, or one that shrank since the link) opens at the end, saying so.
  const pastEnd = initialLine !== undefined && initialLine > document.lineCount
  const bottomPadding = insets.bottom + 24

  // One jump per file and target, once the list knows its height.
  const listRef = useRef<VirtualizedListInstance>(null)
  const revealedRef = useRef<string | null>(null)
  const revealKey = initialLine ? `${relativePath}:${initialLine}` : null
  const reveal = (viewportHeight: number) => {
    if (!revealKey || viewportHeight === 0 || revealedRef.current === revealKey) {
      return
    }
    revealedRef.current = revealKey
    const listEnd = LIST_TOP + document.lineCount * MOBILE_FILE_PREVIEW_LINE_HEIGHT + bottomPadding
    listRef.current?.scrollToOffset({
      offset: target
        ? scrollOffsetForPreviewLine(target, { topInset: LIST_TOP, viewportHeight })
        : Math.max(0, listEnd - viewportHeight),
      animated: false
    })
  }

  return (
    <View className="flex-1 bg-background">
      {truncated ? (
        <MobileFilePreviewTruncatedNote byteLength={byteLength ?? content.length} bar />
      ) : null}
      {pastEnd ? (
        <Text variant="footnote" tone="muted" className="px-4 pt-2">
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
      <VirtualizedList
        ref={listRef}
        data={document}
        getItemCount={getPreviewLineCount}
        getItem={getPreviewLine}
        windowSize={7}
        removeClippedSubviews={Platform.OS === 'android'}
        contentContainerStyle={[LIST_CONTENT, { paddingBottom: bottomPadding }]}
        keyExtractor={(line: PreviewLine) => String(line.newLineNumber)}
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
        renderItem={({ item: line }: { item: PreviewLine }) => (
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
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  return (
    <Text
      variant={bar ? 'footnote' : 'caption'}
      tone="muted"
      className={bar ? 'px-4 pt-2' : 'mb-3'}
    >
      {t('files.filePreviewSourceText.truncatedNote', 'Preview truncated. File size: {{size}}.', {
        size: formatPreviewByteLength(byteLength, t, locale)
      })}
    </Text>
  )
}
