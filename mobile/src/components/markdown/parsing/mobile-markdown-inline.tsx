import type { PhrasingContent } from 'mdast'
import { Fragment, type ReactNode } from 'react'
import type { TextProps } from 'react-native'
import { botItemReferenceNumber } from '../../../../../src/shared/bots/bot-item-references'
import { openExternalLink } from '../../../platform/external-links/external-link'
import {
  detectFilePathSegments,
  isFilePathCodeSpan,
  normalizeFilePath
} from '../links/markdown-file-path-detection'
import { routeMarkdownHref } from '../links/markdown-href-routing'
import { textLongPressProps } from '../../../platform/text-long-press/text-long-press'
import type { MarkdownStyles, MarkdownTone } from '../mobile-markdown-styles'
import { MarkdownText } from '../mobile-markdown-text'
import { inlineLabel } from './mobile-markdown-plain-text'
import { MobileMarkdownMath } from '../math/MobileMarkdownMath'

export type MarkdownInlineContext = {
  // File targets call this when viewer exists; omit to keep paths plain.
  onOpenFile?: (pathText: string) => void
  // A held file target calls this where the surface offers more than opening it.
  onLongPressFile?: (pathText: string) => void
  // `item:<n>` links call this in a bot's chat; omit to keep them words.
  onOpenItem?: (number: number) => void
  // Web links other than mail go here; the screen decides where they open.
  onOpenLink: (url: string) => void
  /** Host-confirmed paths are already links in the tree; draw no others. */
  filePathsLinkedInTree?: boolean
  tone: MarkdownTone
  styles: MarkdownStyles
  textScale: number
  /** Chat text: desktop chat's math delimiters and sizes; otherwise GitHub's. */
  chatMath: boolean
}

type SpanStyle = TextProps['style']

// Send web/mail links to system handler; desktop-compatible file:/scheme-less targets go to onOpenFile.
export function openMarkdownHref(
  href: string,
  ctx: Pick<MarkdownInlineContext, 'onOpenFile' | 'onOpenItem' | 'onOpenLink'>
): void {
  const route = routeMarkdownHref(href)
  if (route.kind === 'web') {
    // Mail links skip the screen's choices: the Orca browser can't open them.
    if (/^mailto:/i.test(route.url)) {
      // Use link-opening seam: RN Linking inside shell page resolves without opening anything.
      openExternalLink(route.url)
    } else {
      ctx.onOpenLink(route.url)
    }
    return
  }
  if (route.kind === 'file' && ctx.onOpenFile) {
    ctx.onOpenFile(route.pathText)
  }
  if (route.kind === 'item') {
    ctx.onOpenItem?.(route.number)
  }
}

// A file target's press props: a tap opens it, a hold offers the surface's other actions.
function filePressProps(pathText: string, ctx: MarkdownInlineContext) {
  const { onLongPressFile } = ctx
  return textLongPressProps(
    () => ctx.onOpenFile?.(pathText),
    onLongPressFile ? () => onLongPressFile(pathText) : undefined
  )
}

// As filePressProps for a link, whose href may name a file.
function hrefPressProps(href: string, ctx: MarkdownInlineContext) {
  const route = routeMarkdownHref(href)
  return route.kind === 'file' && ctx.onOpenFile
    ? filePressProps(route.pathText, ctx)
    : { onPress: () => openMarkdownHref(href, ctx) }
}

// A file path that opens reads in the code face, underlined and without the code fill.
function fileLinkStyle(ctx: MarkdownInlineContext, outer: SpanStyle): SpanStyle {
  const size =
    ctx.textScale !== 1 ? { fontSize: ctx.styles.inlineCode.fontSize * ctx.textScale } : null
  return [
    outer,
    ctx.styles.inlineCode,
    size,
    ctx.tone.inlineCode,
    ctx.styles.link,
    ctx.tone.link,
    ctx.styles.inlineCodeLink
  ]
}

// A plain text run, with tappable file paths split out when onOpenFile is provided.
function renderTextRun(
  text: string,
  key: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  const { onOpenFile, filePathsLinkedInTree } = ctx
  if (!onOpenFile || filePathsLinkedInTree) {
    return text
  }
  const segments = detectFilePathSegments(text)
  if (segments.length === 1 && segments[0]!.type === 'text') {
    return text
  }
  return segments.map((segment, segmentIndex) =>
    segment.type === 'file' ? (
      <MarkdownText
        key={`${key}:${segmentIndex}`}
        style={fileLinkStyle(ctx, outer)}
        {...filePressProps(segment.path, ctx)}
      >
        {segment.value}
      </MarkdownText>
    ) : (
      <Fragment key={`${key}:${segmentIndex}`}>{segment.value}</Fragment>
    )
  )
}

function renderLink(
  key: string,
  label: string,
  url: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  // A link that is a path to a file, as Orca links one in the text, reads as the path it is.
  const path = routeMarkdownHref(url).kind === 'file' && isFilePathCodeSpan(label)
  return (
    <MarkdownText
      key={key}
      style={path ? fileLinkStyle(ctx, outer) : [outer, ctx.styles.link, ctx.tone.link]}
      {...hrefPressProps(url, ctx)}
    >
      {label}
    </MarkdownText>
  )
}

// A span keeps its line's leading; only its own smaller size scales.
function renderInlineCode(
  key: string,
  code: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle,
  press?: Pick<TextProps, 'onPress'>
): ReactNode {
  const size =
    ctx.textScale !== 1 ? { fontSize: ctx.styles.inlineCode.fontSize * ctx.textScale } : null
  const style = [outer, ctx.styles.inlineCode, size, ctx.tone.inlineCode]
  // Code that opens something keeps the code face; its underline says it opens, so the fill goes.
  return press ? (
    <MarkdownText key={key} style={fileLinkStyle(ctx, outer)} {...press}>
      {code}
    </MarkdownText>
  ) : (
    <MarkdownText key={key} style={style}>
      {code}
    </MarkdownText>
  )
}

function renderPhrasing(
  node: PhrasingContent,
  key: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  switch (node.type) {
    case 'text':
      return <Fragment key={key}>{renderTextRun(node.value, key, ctx, outer)}</Fragment>
    case 'break':
      return <Fragment key={key}>{'\n'}</Fragment>
    case 'emphasis':
    case 'strong':
    case 'delete': {
      const emphasis =
        node.type === 'strong'
          ? // A tone recolours bold text, but bold keeps its weight over a tone's weight.
            [ctx.styles.bold, ctx.tone.text, { fontWeight: ctx.styles.bold.fontWeight }]
          : node.type === 'emphasis'
            ? ctx.styles.italic
            : ctx.styles.strike
      const spanStyle = [outer, emphasis]
      return (
        <MarkdownText key={key} style={spanStyle}>
          {renderInline(node.children, ctx, spanStyle, `${key}.`)}
        </MarkdownText>
      )
    }
    case 'inlineCode':
      return ctx.onOpenFile && !ctx.filePathsLinkedInTree && isFilePathCodeSpan(node.value)
        ? renderInlineCode(
            key,
            node.value,
            ctx,
            outer,
            filePressProps(normalizeFilePath(node.value.trim()), ctx)
          )
        : renderInlineCode(key, node.value, ctx, outer)
    case 'link': {
      const only = node.children.length === 1 ? node.children[0] : undefined
      // `item:<n>` where nothing opens items stays words, as desktop draws it.
      const inert = !ctx.onOpenItem && botItemReferenceNumber(node.url) !== null
      if (only?.type === 'inlineCode') {
        return renderInlineCode(
          key,
          only.value,
          ctx,
          outer,
          inert ? undefined : hrefPressProps(node.url, ctx)
        )
      }
      return inert ? (
        <Fragment key={key}>{inlineLabel(node)}</Fragment>
      ) : (
        renderLink(key, inlineLabel(node), node.url, ctx, outer)
      )
    }
    case 'htmlSpan': {
      const tagStyle =
        node.tag === 'kbd'
          ? [ctx.styles.inlineCode, ctx.styles.kbd, ctx.tone.inlineCode]
          : node.tag === 'sup' || node.tag === 'sub'
            ? [
                ctx.styles[node.tag],
                ctx.textScale !== 1
                  ? { fontSize: ctx.styles[node.tag].fontSize * ctx.textScale }
                  : null
              ]
            : node.tag === 'ins'
              ? ctx.styles.ins
              : null
      const spanStyle = [outer, tagStyle]
      return (
        <MarkdownText key={key} style={spanStyle}>
          {renderInline(node.children, ctx, spanStyle, `${key}.`)}
        </MarkdownText>
      )
    }
    case 'inlineMath':
      return (
        <MobileMarkdownMath
          key={key}
          value={node.value}
          source={node.source}
          display={false}
          githubSizes={!ctx.chatMath}
          style={outer}
        />
      )
    case 'image':
      return renderLink(key, inlineLabel(node), node.url, ctx, outer)
    case 'footnoteReference':
      return (
        // GitHub's raised note number.
        <MarkdownText
          key={key}
          style={[
            outer,
            ctx.styles.sup,
            ctx.textScale !== 1 ? { fontSize: ctx.styles.sup.fontSize * ctx.textScale } : null,
            ctx.styles.footnoteReference,
            ctx.tone.link
          ]}
        >
          {inlineLabel(node)}
        </MarkdownText>
      )
    case 'mention':
      return (
        <MarkdownText key={key} style={[outer, ctx.styles.mention]}>
          {node.value}
        </MarkdownText>
      )
    case 'html':
      return <Fragment key={key}>{node.value}</Fragment>
    // markdown-it resolves references itself, so these only carry their text.
    case 'linkReference':
    case 'imageReference':
      return <Fragment key={key}>{inlineLabel(node)}</Fragment>
  }
}

/** Inline content as spans. iOS range-selectable spans are styled from the root alone, so `outer`
 *  restates the enclosing emphasis on every span inside it. */
export function renderInline(
  nodes: readonly PhrasingContent[],
  ctx: MarkdownInlineContext,
  outer?: SpanStyle,
  keyPrefix = ''
): ReactNode[] {
  return nodes.map((node, index) => renderPhrasing(node, `${keyPrefix}${index}`, ctx, outer))
}
