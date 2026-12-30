import { renderImageHeading, renderImageParagraph } from './mobile-markdown-image-paragraph'
import {
  mobileMarkdownBlockIsLiteral,
  mobileMarkdownNestedBlocks,
  mobileMarkdownParagraphImages
} from './mobile-markdown-image-placement'
import type { Code, Heading, List, RootContent } from 'mdast'
import { Fragment, type ReactNode, type RefCallback } from 'react'
import {
  Pressable,
  Text as NativeText,
  View,
  type HostInstance,
  type StyleProp,
  type TextStyle
} from 'react-native'
import type { NativeChatVisualDirective } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import { isMobileMermaidLanguage } from './mobile-mermaid-language'
import { renderMobileMarkdownCarouselCode } from './MobileMarkdownImageCarousel'
import { renderTable } from './mobile-markdown-table'
import {
  mobileMarkdownCardPlaceholderIndex,
  mobileMarkdownVisualPlaceholderIndex
} from './mobile-markdown-visual-lines'
import { MobileMarkdownBotCard } from './MobileMarkdownBotCard'
import type { NativeChatDirectiveBotCard } from '../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import {
  openMarkdownHref,
  renderInline,
  type MarkdownInlineContext
} from '../parsing/mobile-markdown-inline'
import { scaledMarkdownText } from '../mobile-markdown-styles'
import { MarkdownText } from '../mobile-markdown-text'
import { codeFenceClosed } from './mobile-markdown-code-nodes'
import { listItemReadsRtl, listNumberDigits } from './mobile-markdown-list-item-direction'
import { plainText } from '../parsing/mobile-markdown-plain-text'
import { MermaidDiagram } from '../../mermaid/MermaidDiagram'
import { MobileMarkdownCallout } from './MobileMarkdownCallout'
import { MobileMarkdownListMarker } from './MobileMarkdownListMarker'
import { MobileMarkdownCodeBlock } from './MobileMarkdownCodeBlock'
import { MobileMarkdownDetails } from './MobileMarkdownDetails'
import { MobileMarkdownMath } from '../math/MobileMarkdownMath'
import { drawnBlock } from './mobile-markdown-drawn-blocks'
import { mobileMarkdownSourceLinesDataSet } from '../mobile-markdown-blocks-marker'
import type { Translate } from '../../../i18n/mobile-i18n'
import { pressedStyle, type MobilePalette } from '../../../theme/mobile-theme'

/** Prose base size — passed to MermaidDiagram fallback mono text. */
const MERMAID_BASE = 13

/** A field added here is compared in mobile-markdown-drawn-blocks' `sameContext` too. */
export type MarkdownBlockContext = MarkdownInlineContext & {
  colors: MobilePalette
  t: Translate
  /** The text is still arriving: a diagram stays code until it stops. */
  growing: boolean
  /** Multiplies prose line heights; code keeps its own. */
  lineSpacing: number
  /** The prose's face; undefined keeps the system font. */
  fontFamily?: string
  listText: StyleProp<TextStyle>
  listMarker: StyleProp<TextStyle>
  /** How many lists hold this block, which picks a bullet's shape; undefined outside any. */
  listLevel?: number
  /** Interactive children own their touches and must forward the row action. */
  rowLongPress?: () => void
  directives: readonly NativeChatVisualDirective[]
  /** Bot cards the reply's lines name, by their placeholder index. */
  cards: readonly NativeChatDirectiveBotCard[]
  /** Null or undefined leaves the image a link. */
  renderImage?: MarkdownImageRender
  /** Linked images, rows of images and images in headings draw as a document lays them out. */
  documentImages: boolean
  renderVisual?: (directive: NativeChatVisualDirective, index: number) => ReactNode
  mermaidOccurrences: Map<string, number>
  /** Keeps a drawn heading's view, so an in-page link can scroll to it. */
  headingRef?: (node: Heading) => RefCallback<HostInstance>
  /** Annotates rendered blocks with parser source line ranges for user-message paragraph quoting. */
  markSourceLines?: boolean
}

/** How a document draws an image: `inline` beside others in a row (its own width, no caption),
 *  `centered` as its HTML placed it, and `onPress` for a linked image, which opens the link. */
export type MarkdownImageLayout = { inline?: boolean; centered?: boolean; onPress?: () => void }
export type MarkdownImageRender = (
  href: string,
  alt: string,
  width?: number,
  layout?: MarkdownImageLayout
) => ReactNode

/** How a paragraph draws in the container holding it. */
export type ParagraphText = { style: StyleProp<TextStyle>; selectable: boolean }

function sourceLinesProps(
  ctx: MarkdownBlockContext,
  node: RootContent
): { dataSet: Record<string, string> } | undefined {
  return ctx.markSourceLines ? mobileMarkdownSourceLinesDataSet(node.position) : undefined
}

function withSourceLinesWrapper(
  key: number,
  ctx: MarkdownBlockContext,
  node: RootContent,
  element: ReactNode
): ReactNode {
  const props = sourceLinesProps(ctx, node)
  return props ? (
    <View key={key} {...props}>
      {element}
    </View>
  ) : (
    element
  )
}

function renderCode(node: Code, key: number, ctx: MarkdownBlockContext): ReactNode {
  const closed = codeFenceClosed(node)
  if (!isMobileMermaidLanguage(node.lang ?? undefined)) {
    return withSourceLinesWrapper(key, ctx, node, renderCodeBlock(node, key, ctx, closed))
  }
  const draw = closed && !ctx.growing
  let blockKey: number | string = key
  if (draw) {
    const occurrence = ctx.mermaidOccurrences.get(node.value) ?? 0
    ctx.mermaidOccurrences.set(node.value, occurrence + 1)
    blockKey = `${node.value}:${occurrence}`
  }
  // Keep code mounted as the fence closes. The block path spans the later swap, including its margin.
  return (
    <View
      key={blockKey}
      testID={closed ? 'mermaid-block' : undefined}
      {...sourceLinesProps(ctx, node)}
    >
      {draw ? (
        <MermaidDiagram source={node.value} base={MERMAID_BASE} />
      ) : (
        renderCodeBlock(node, key, ctx, closed)
      )}
    </View>
  )
}

function renderCodeBlock(
  node: Code,
  key: number,
  ctx: MarkdownBlockContext,
  closed: boolean
): ReactNode {
  return (
    (!ctx.growing && closed
      ? renderMobileMarkdownCarouselCode(node.lang, node.value, key, ctx.textScale, ctx.renderImage)
      : null) ?? (
      <MobileMarkdownCodeBlock
        key={key}
        code={node.value}
        language={node.lang ?? undefined}
        codeText={ctx.styles.codeText}
        textScale={ctx.textScale}
        sourceLine={node.position?.start.line}
        fadeColor={String(ctx.styles.codeFade.backgroundColor)}
        streaming={ctx.growing && !closed}
      />
    )
  )
}

function renderList(node: List, key: number, ctx: MarkdownBlockContext, depth: number): ReactNode {
  const { styles } = ctx
  const level = ctx.listLevel ?? 0
  const itemCtx: MarkdownBlockContext = { ...ctx, listLevel: level + 1 }
  const nested = mobileMarkdownNestedBlocks(node, depth)
  const itemText: ParagraphText = { style: ctx.listText, selectable: true }
  const numberDigits = node.ordered ? listNumberDigits(node) : 1
  return (
    <View key={key} style={styles.list}>
      {node.children.map((item, itemIndex) => {
        const rtl = listItemReadsRtl(nested[itemIndex]!, ctx.renderImage)
        const itemSourceLines = ctx.markSourceLines
          ? mobileMarkdownSourceLinesDataSet(item.position)
          : undefined
        return (
          <View
            key={itemIndex}
            {...itemSourceLines}
            style={[
              styles.listItem,
              !node.ordered && item.checked == null && styles.listItemBullet,
              rtl && styles.listItemRtl
            ]}
          >
            <MobileMarkdownListMarker
              list={node}
              item={item}
              index={itemIndex}
              numberDigits={numberDigits}
              level={level}
              rtl={rtl}
              ctx={ctx}
            />
            <View style={styles.listItemBody}>
              {renderBlocks(nested[itemIndex]!.nodes, itemCtx, itemText, nested[itemIndex]!.depth)}
            </View>
          </View>
        )
      })}
    </View>
  )
}

function renderBlock(
  node: RootContent,
  key: number,
  ctx: MarkdownBlockContext,
  text: ParagraphText,
  depth: number
): ReactNode {
  const { styles, t } = ctx
  if (mobileMarkdownBlockIsLiteral(node, depth)) {
    return (
      <MarkdownText key={key} selectable={text.selectable} style={text.style}>
        {plainText(node)}
      </MarkdownText>
    )
  }
  if (node.type === 'table') {
    return withSourceLinesWrapper(key, ctx, node, renderTable(node, key, ctx, depth))
  }
  const nested = mobileMarkdownNestedBlocks(node, depth)[0]
  switch (node.type) {
    case 'paragraph': {
      const [only] = node.children
      const visual =
        node.children.length === 1 && only?.type === 'text'
          ? mobileMarkdownVisualPlaceholderIndex(only.value, ctx.directives.length)
          : null
      const cardIndex =
        node.children.length === 1 && only?.type === 'text'
          ? mobileMarkdownCardPlaceholderIndex(only.value, ctx.cards.length)
          : null
      const card = cardIndex === null ? undefined : ctx.cards[cardIndex]
      if (card) {
        return <MobileMarkdownBotCard key={`card:${cardIndex}`} card={card} text={text} />
      }
      if (visual !== null) {
        const directive = ctx.directives[visual]
        return directive && ctx.renderVisual ? (
          <Fragment key={`visual:${visual}:${directive.file}`}>
            {ctx.renderVisual(directive, visual)}
          </Fragment>
        ) : null
      }
      const withImages = renderImageParagraph(
        node.children,
        mobileMarkdownParagraphImages(node, depth),
        key,
        ctx,
        text
      )
      if (withImages) {
        return withSourceLinesWrapper(key, ctx, node, withImages)
      }
      if (node.children.length === 1 && only?.type === 'image' && /^https?:\/\//i.test(only.url)) {
        return withSourceLinesWrapper(
          key,
          ctx,
          node,
          <Pressable
            key={key}
            style={({ pressed }) => [styles.imageFrame, pressed && pressedStyle]}
            onPress={() => openMarkdownHref(only.url, ctx)}
            onLongPress={ctx.rowLongPress}
          >
            <NativeText style={[styles.paragraph, styles.link]}>
              {only.alt || t('components.markdownBlocks.openImage', 'Open image')}
            </NativeText>
            <NativeText style={styles.imageCaption} numberOfLines={1}>
              {only.url}
            </NativeText>
          </Pressable>
        )
      }
      return (
        <MarkdownText
          key={key}
          selectable={text.selectable}
          style={text.style}
          {...sourceLinesProps(ctx, node)}
        >
          {renderInline(node.children, ctx)}
        </MarkdownText>
      )
    }
    case 'heading': {
      const style = [
        styles.heading,
        depth === 0 && key > 0 ? styles.headingSpacing : null,
        node.depth === 1 ? styles.headingTitle : node.depth === 2 ? styles.headingLarge : null,
        scaledMarkdownText(
          node.depth === 1
            ? styles.headingTitle
            : node.depth === 2
              ? styles.headingLarge
              : styles.heading,
          ctx.textScale,
          ctx.lineSpacing
        ),
        ctx.fontFamily ? { fontFamily: ctx.fontFamily } : null,
        ctx.tone.heading ?? ctx.tone.text
      ]
      return (
        renderImageHeading(node, key, ctx, style) ?? (
          <MarkdownText
            key={key}
            ref={ctx.headingRef?.(node)}
            selectable
            style={style}
            {...sourceLinesProps(ctx, node)}
          >
            {renderInline(node.children, ctx)}
          </MarkdownText>
        )
      )
    }
    case 'blockquote':
      // A GitHub alert's body is ordinary text, not a muted quote.
      return node.data?.callout ? (
        <MobileMarkdownCallout
          key={key}
          kind={node.data.callout}
          title={node.data.calloutTitle}
          styles={styles}
          textScale={ctx.textScale}
        >
          {renderBlocks(nested!.nodes, ctx, { style: text.style, selectable: true }, nested!.depth)}
        </MobileMarkdownCallout>
      ) : (
        <View key={key} style={styles.quote}>
          {renderBlocks(
            nested!.nodes,
            ctx,
            {
              style: [
                styles.quoteText,
                scaledMarkdownText(styles.quoteText, ctx.textScale, ctx.lineSpacing),
                ctx.fontFamily ? { fontFamily: ctx.fontFamily } : null,
                ctx.tone.secondary
              ],
              selectable: true
            },
            nested!.depth
          )}
        </View>
      )
    case 'code':
      return renderCode(node, key, ctx)
    case 'math':
      return withSourceLinesWrapper(
        key,
        ctx,
        node,
        <MobileMarkdownMath
          key={key}
          value={node.value}
          source={node.source}
          display
          githubSizes={!ctx.chatMath}
          style={text.style}
        />
      )
    case 'list':
      return renderList(node, key, ctx, depth)
    case 'thematicBreak':
      return <View key={key} style={styles.rule} />
    case 'details':
      return (
        <MobileMarkdownDetails
          key={key}
          open={node.open}
          summaryStyle={text.style}
          summary={
            node.summary.length > 0
              ? renderInline(node.summary, ctx)
              : t('pullRequest.markdownBlocks.details', 'Details')
          }
        >
          {renderBlocks(nested!.nodes, ctx, text, nested!.depth)}
        </MobileMarkdownDetails>
      )
    case 'footnoteDefinition': {
      const rtl = listItemReadsRtl(nested!, ctx.renderImage)
      return (
        <View key={key} style={[styles.listItem, rtl && styles.listItemRtl]}>
          <NativeText style={[ctx.listMarker, rtl && styles.listMarkerRtl]}>
            {`${node.label ?? node.identifier}.`}
          </NativeText>
          <View style={styles.listItemBody}>
            {renderBlocks(
              nested!.nodes,
              ctx,
              { style: ctx.listText, selectable: true },
              nested!.depth
            )}
          </View>
        </View>
      )
    }
    case 'html':
      return (
        <MarkdownText
          key={key}
          selectable={text.selectable}
          style={text.style}
          {...sourceLinesProps(ctx, node)}
        >
          {node.value}
        </MarkdownText>
      )
    // Inline content never sits at block level in a parsed tree; drawn as text if it does.
    case 'break':
    case 'delete':
    case 'emphasis':
    case 'footnoteReference':
    case 'image':
    case 'imageReference':
    case 'inlineCode':
    case 'inlineMath':
    case 'link':
    case 'linkReference':
    case 'strong':
    case 'text':
      return (
        <MarkdownText key={key} selectable={text.selectable} style={text.style}>
          {renderInline([node], ctx)}
        </MarkdownText>
      )
    case 'definition':
    case 'listItem':
    case 'tableCell':
    case 'tableRow':
    case 'yaml':
      return null
  }
}

/** Block content as views; `text` is how paragraphs draw in the container holding them. */
export function renderBlocks(
  nodes: readonly RootContent[],
  ctx: MarkdownBlockContext,
  text: ParagraphText,
  depth = 0
): ReactNode[] {
  return nodes.map((node, index) =>
    depth === 0
      ? drawnBlock(node, ctx, text, () => renderBlock(node, index, ctx, text, 0))
      : renderBlock(node, index, ctx, text, depth)
  )
}
