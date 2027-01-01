import type { Heading, Image, PhrasingContent } from 'mdast'
import { Fragment, type ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type TextStyle } from 'react-native'
import { isNativeChatConversationScheme } from '../../../../../src/shared/native-chat/links/native-chat-conversation-link'
import { MarkdownText } from '../mobile-markdown-text'
import { openMarkdownHref, renderInline } from '../parsing/mobile-markdown-inline'
import { spacing } from '../../../theme/mobile-theme'
import type { MarkdownBlockContext, ParagraphText } from './mobile-markdown-blocks'

function isBlankInline(node: PhrasingContent): boolean {
  return node.type === 'break' || (node.type === 'text' && node.value.trim() === '')
}

/** An image, or in a document a link around nothing but one (`[![alt](src)](href)`), with its link. */
function drawnImage(
  node: PhrasingContent,
  ctx: MarkdownBlockContext
): { image: Image; link?: string } | null {
  if (node.type === 'image') {
    return { image: node }
  }
  if (!ctx.documentImages || node.type !== 'link' || isNativeChatConversationScheme(node.url)) {
    return null
  }
  const inner = node.children.filter((child) => !isBlankInline(child))
  return inner.length === 1 && inner[0]!.type === 'image'
    ? { image: inner[0]!, link: node.url }
    : null
}

function drawImage(child: PhrasingContent, ctx: MarkdownBlockContext, inline: boolean): ReactNode {
  const drawn = drawnImage(child, ctx)
  if (!drawn || !ctx.renderImage) {
    return null
  }
  const { image, link } = drawn
  return ctx.renderImage(image.url, image.alt ?? '', image.data?.width, {
    inline,
    centered: image.data?.centered,
    onPress: link ? () => openMarkdownHref(link, ctx) : undefined
  })
}

/** The text gathered in `run` as one part, then an empty run. */
function flushRun(
  parts: ReactNode[],
  run: PhrasingContent[],
  ctx: MarkdownBlockContext,
  text: ParagraphText
): void {
  if (!run.every(isBlankInline)) {
    parts.push(
      <MarkdownText key={parts.length} selectable={text.selectable} style={text.style}>
        {renderInline(trimRunEdges(run), ctx)}
      </MarkdownText>
    )
  }
  run.length = 0
}

/** A document's images side by side, wrapping like GitHub's inline images, with the text between
 *  them (a heading's title); a break starts a new line. Null if `renderImage` declines one. */
function renderImageRow(
  children: PhrasingContent[],
  key: number,
  ctx: MarkdownBlockContext,
  paragraphText: ParagraphText,
  heading?: Heading
): ReactNode {
  // A title longer than the row wraps inside it instead of running past the edge.
  const text = { ...paragraphText, style: [paragraphText.style, styles.text] }
  const parts: ReactNode[] = []
  const run: PhrasingContent[] = []
  let centered = false
  for (const child of children) {
    const drawn = drawnImage(child, ctx)
    if (!drawn && child.type === 'break') {
      flushRun(parts, run, ctx, text)
      parts.push(<View key={parts.length} style={styles.break} />)
      continue
    }
    if (!drawn) {
      run.push(child)
      continue
    }
    const image = drawImage(child, ctx, true)
    if (image === null || image === undefined) {
      return null
    }
    flushRun(parts, run, ctx, text)
    parts.push(<Fragment key={parts.length}>{image}</Fragment>)
    centered ||= drawn.image.data?.centered === true
  }
  flushRun(parts, run, ctx, text)
  return (
    <View
      key={key}
      ref={heading && ctx.headingRef?.(heading)}
      style={[styles.row, centered && styles.centered]}
    >
      {parts}
    </View>
  )
}

/** In a document, a heading holding an image (a README's logo) draws it beside the title. */
export function renderImageHeading(
  heading: Heading,
  key: number,
  ctx: MarkdownBlockContext,
  style: StyleProp<TextStyle>
): ReactNode {
  return ctx.documentImages && heading.children.some((child) => drawnImage(child, ctx))
    ? renderImageRow(heading.children, key, ctx, { style, selectable: true }, heading)
    : null
}

/** In a document, a paragraph of images and nothing else: two or more (a README's badges), or one
 *  link (a badge or logo), which GitHub draws at its own size without a caption. */
function isImageRow(children: PhrasingContent[], ctx: MarkdownBlockContext): boolean {
  let images = 0
  let linked = false
  for (const child of children) {
    const drawn = drawnImage(child, ctx)
    if (drawn) {
      images += 1
      linked ||= drawn.link !== undefined
    } else if (!isBlankInline(child)) {
      return false
    }
  }
  return ctx.documentImages && (images > 1 || (images === 1 && linked))
}

/** Images draw as blocks between the paragraph's text runs, or in a document a paragraph of only
 *  images as a row; an image `renderImage` declines stays a link. */
export function renderImageParagraph(
  children: PhrasingContent[],
  images: readonly Image[],
  key: number,
  ctx: MarkdownBlockContext,
  text: ParagraphText
): ReactNode {
  if (!ctx.renderImage || (images.length === 0 && !ctx.documentImages)) {
    return null
  }
  const row = isImageRow(children, ctx) ? renderImageRow(children, key, ctx, text) : null
  if (row) {
    return row
  }
  const eligibleImages = new Set(images)
  const parts: ReactNode[] = []
  const run: PhrasingContent[] = []
  let drewImage = false
  for (const child of children) {
    // A linked image inside a sentence stays its link text, as before; only rows draw those.
    const image =
      child.type === 'image' && eligibleImages.has(child) ? drawImage(child, ctx, false) : null
    if (image === null || image === undefined) {
      run.push(child)
      continue
    }
    flushRun(parts, run, ctx, text)
    parts.push(<Fragment key={parts.length}>{image}</Fragment>)
    drewImage = true
  }
  if (!drewImage) {
    return null
  }
  flushRun(parts, run, ctx, text)
  // One wrapper whatever the part count, so a growing paragraph never remounts its images.
  return (
    <View key={key} style={ctx.styles.imageParagraph}>
      {parts}
    </View>
  )
}

// The line breaks beside an image would otherwise leave blank lines in the text around it.
function trimRunEdges(run: PhrasingContent[]): PhrasingContent[] {
  let start = 0
  let end = run.length
  while (start < end && run[start]?.type === 'break') {
    start += 1
  }
  while (end > start && run[end - 1]?.type === 'break') {
    end -= 1
  }
  const trimmed = run.slice(start, end)
  const first = trimmed[0]
  if (first?.type === 'text') {
    trimmed[0] = { ...first, value: first.value.trimStart() }
  }
  const last = trimmed.at(-1)
  if (last?.type === 'text') {
    trimmed[trimmed.length - 1] = { ...last, value: last.value.trimEnd() }
  }
  return trimmed
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  centered: { justifyContent: 'center' },
  text: { flexShrink: 1 },
  break: { flexBasis: '100%', height: 0 }
})
