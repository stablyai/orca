import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Platform,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
  type TextStyle
} from 'react-native'
import { MobileSyntaxSegments } from '../../components/code-presentation/MobileSyntaxSegments'
import { formatPreviewByteLength } from './mobile-file-preview-response'
import {
  buildMobileFilePreviewBlocks,
  type MobileFilePreviewBlocks
} from './mobile-file-preview-blocks'
import type { MobileFilePreviewLineColumn } from './mobile-file-preview-line-column'
import { mobileFilePreviewSyntaxSegments } from './mobile-file-preview-syntax'
import { useMobileFilePreviewSelection } from './use-mobile-file-preview-selection'
import { useMobileFilePreviewSyntax } from './use-mobile-file-preview-syntax'
import { useMobileFilePreviewViewport } from './use-mobile-file-preview-viewport'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'
import { resolveMobileSyntaxLanguage } from '../session-documents/mobile-file-syntax'
import { mobileSessionReaderStylesSheet } from '../session-documents/mobile-session-reader-styles'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { spacing } from '../../theme/mobile-theme'

type Props = {
  relativePath: string
  content: string
  truncated?: boolean
  byteLength?: number
  lineColumn?: MobileFilePreviewLineColumn | null
  preferredLanguage?: string
  accessibilityLabel?: string
  variant?: 'session'
}

type SourceProps = {
  source: MobileFilePreviewBlocks
  language: string
  note: React.ReactNode
  label: string
  reveal: boolean
  scrollStyle: React.ComponentProps<typeof ScrollView>['style']
  contentStyle: React.ComponentProps<typeof ScrollView>['contentContainerStyle']
  textStyle: TextStyle & { fontSize: number; lineHeight: number }
}

const isWeb = Platform.OS === 'web'
const WEB_SCROLL_STYLE = { minHeight: 0, overflowAnchor: 'none' as const }
const WEB_REGION = { role: 'region' as const }
const SourceRenderer = isWeb ? WebSourceList : NativeSourceText

export function MobileFilePreviewSourceText({
  relativePath,
  content,
  lineColumn,
  preferredLanguage,
  truncated,
  byteLength,
  accessibilityLabel,
  variant
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const sessionStyles = useThemedStyles(mobileSessionReaderStylesSheet)
  const t = useMobileTranslation()
  const line = lineColumn?.line
  const column = lineColumn?.column ?? null
  const source = useMemo(
    () =>
      buildMobileFilePreviewBlocks(content, line === undefined ? null : { line, column }, !isWeb),
    [content, line, column]
  )
  const language = resolveMobileSyntaxLanguage(relativePath, preferredLanguage)
  const [revision, setRevision] = useState({ source, number: 0 })
  if (revision.source !== source) {
    setRevision({ source, number: revision.number + 1 })
  }

  return (
    <SourceRenderer
      key={JSON.stringify([relativePath, language, revision.number])}
      source={source}
      language={language}
      reveal={line !== undefined && source.text.length > 0}
      label={accessibilityLabel ?? t('files.filePreviewSourceText.previewLabel', 'File preview')}
      scrollStyle={variant === 'session' ? sessionStyles.filePreviewScroll : styles.scroll}
      contentStyle={variant === 'session' ? sessionStyles.filePreviewContent : styles.textContent}
      textStyle={variant === 'session' ? sessionStyles.filePreviewText : styles.textPreview}
      note={
        truncated ? (
          <MobileFilePreviewTruncatedNote byteLength={byteLength ?? content.length} />
        ) : null
      }
    />
  )
}

function WebSourceList({
  source,
  language,
  note,
  label,
  reveal,
  scrollStyle,
  contentStyle,
  textStyle
}: SourceProps) {
  const scroll = useRef<ScrollViewInstance>(null)
  const [noteHeight, setNoteHeight] = useState<number>()
  const viewport = useMobileFilePreviewViewport(
    scroll,
    source,
    textStyle.fontSize,
    textStyle.lineHeight,
    note ? noteHeight : 0,
    reveal
  )
  const { visible } = viewport
  const { pinned, selecting } = useMobileFilePreviewSelection(scroll, source)
  const syntax = useMobileFilePreviewSyntax(
    source.text,
    language,
    source.blocks[visible.first].start,
    selecting
  )
  const indices = new Set(pinned)
  for (let index = visible.start; index <= visible.end; index++) {
    indices.add(index)
  }
  const noteWebProps = { dataSet: { sourceNote: 'true' } }
  const trackWebProps = { dataSet: { sourceTrack: 'true' } }

  return (
    <ScrollView
      {...WEB_REGION}
      ref={scroll}
      accessibilityLabel={label}
      style={[scrollStyle, WEB_SCROLL_STYLE, reveal && !viewport.positioned && { opacity: 0 }]}
      contentContainerStyle={contentStyle}
      onLayout={viewport.onLayout}
      scrollEventThrottle={1}
      onScroll={(event) => viewport.onScroll(event.nativeEvent.contentOffset.y)}
    >
      {note ? (
        <View
          {...noteWebProps}
          onLayout={(event) => setNoteHeight(event.nativeEvent.layout.height)}
        >
          {note}
        </View>
      ) : null}
      <View
        {...trackWebProps}
        onLayout={viewport.onLayout}
        style={{ height: viewport.trackHeight, position: 'relative', overflow: 'hidden' }}
      >
        {[...indices]
          .sort((a, b) => a - b)
          .map((index) => {
            const block = source.blocks[index]
            const text = source.text.slice(block.start, block.end)
            const segments =
              syntax && mobileFilePreviewSyntaxSegments(syntax, source.text, block.start, block.end)
            return (
              <WebSourceBlock
                key={block.start}
                index={index}
                text={text}
                segments={segments}
                top={viewport.heights.offset(index)}
                width={viewport.blockWidth}
                measureBlock={viewport.measureBlock}
                targetOffset={
                  reveal && index === source.targetBlock
                    ? source.targetOffset - block.start
                    : undefined
                }
                style={textStyle}
                emptyLine={source.text.length > 0 && block.start === block.end}
              />
            )
          })}
      </View>
    </ScrollView>
  )
}

function WebSourceBlock({
  index,
  text,
  segments,
  top,
  width,
  targetOffset,
  style,
  emptyLine,
  measureBlock
}: {
  index: number
  text: string
  segments?: ReturnType<typeof mobileFilePreviewSyntaxSegments>
  top: number
  width: number
  targetOffset?: number
  style: SourceProps['textStyle']
  emptyLine: boolean
  measureBlock: (index: number, width: number, height: number, targetTop?: number) => void
}) {
  const textRef = useRef<React.ComponentRef<typeof Text>>(null)
  const measure = useCallback(() => {
    const node = textRef.current
    if (!(node instanceof HTMLElement) || width <= 0) {
      return
    }
    const bounds = node.getBoundingClientRect()
    const columnTop =
      targetOffset === undefined
        ? undefined
        : webTextOffsetTop(
            node,
            bounds,
            text[targetOffset] === '\n' && targetOffset > 0 && text[targetOffset - 1] !== '\n'
              ? targetOffset - 1
              : targetOffset,
            style.lineHeight
          )
    measureBlock(index, bounds.width, bounds.height, columnTop)
  }, [index, measureBlock, style.lineHeight, targetOffset, text, width])
  useLayoutEffect(measure, [measure])
  const webProps = { dataSet: { sourceBlock: index } }

  return (
    <View style={{ position: 'absolute', left: 0, right: 0, top }}>
      <Text
        {...webProps}
        ref={textRef}
        selectable
        onLayout={measure}
        style={[
          style,
          emptyLine && { minHeight: style.lineHeight },
          text.endsWith('\n') && { paddingBottom: style.lineHeight }
        ]}
      >
        {segments ? <MobileSyntaxSegments segments={segments} /> : text}
      </Text>
    </View>
  )
}

function webTextOffsetTop(
  node: HTMLElement,
  bounds: DOMRect,
  offset: number,
  rowHeight: number
): number {
  const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  const range = node.ownerDocument.createRange()
  for (let child = walker.nextNode(); child; child = walker.nextNode()) {
    const length = child.textContent?.length ?? 0
    if (offset < length) {
      range.setStart(child, offset)
      range.setEnd(child, offset + 1)
      return range.getBoundingClientRect().top - bounds.top
    }
    offset -= length
  }
  return Math.max(0, bounds.height - rowHeight)
}

function NativeSourceText({
  source,
  language,
  note,
  label,
  reveal,
  scrollStyle,
  contentStyle,
  textStyle
}: SourceProps) {
  // Native selection belongs to one host Text and cannot span virtualized paragraphs.
  const scroll = useRef<ScrollViewInstance>(null)
  const positioned = useRef(false)
  const [contentHeight, setContentHeight] = useState(0)
  const [noteHeight, setNoteHeight] = useState(0)
  const [targetTop, setTargetTop] = useState<number>()
  const syntax = useMobileFilePreviewSyntax(source.text, language, 0)
  const segments =
    syntax && mobileFilePreviewSyntaxSegments(syntax, source.text, 0, source.text.length)
  useLayoutEffect(() => {
    if (
      !positioned.current &&
      contentHeight > 0 &&
      targetTop !== undefined &&
      (!note || noteHeight > 0)
    ) {
      scroll.current?.scrollTo({ y: spacing.lg + noteHeight + targetTop, animated: false })
      positioned.current = true
    }
  }, [contentHeight, note, noteHeight, targetTop])

  return (
    <ScrollView
      ref={scroll}
      style={scrollStyle}
      contentContainerStyle={contentStyle}
      onContentSizeChange={(_, height) => setContentHeight(height)}
    >
      {note ? (
        <View onLayout={(event) => setNoteHeight(event.nativeEvent.layout.height)}>{note}</View>
      ) : null}
      <Text
        selectable
        style={textStyle}
        accessibilityLabel={label}
        onTextLayout={
          reveal
            ? (event) => {
                const lines = event.nativeEvent.lines
                let offset = source.targetOffset
                for (const line of lines) {
                  if (offset < line.text.length) {
                    setTargetTop(line.y)
                    return
                  }
                  offset -= line.text.length
                }
                setTargetTop(lines.at(-1)?.y ?? 0)
              }
            : undefined
        }
      >
        {segments ? <MobileSyntaxSegments segments={segments} /> : source.text}
      </Text>
    </ScrollView>
  )
}

export function MobileFilePreviewTruncatedNote({ byteLength }: { byteLength: number }) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  return (
    <Text style={styles.truncatedNote}>
      {t('files.filePreviewSourceText.truncatedNote', 'Preview truncated. File size: {{size}}.', {
        size: formatPreviewByteLength(byteLength, t, locale)
      })}
    </Text>
  )
}
