import type { PhrasingContent } from 'mdast'
import { Fragment, type ReactNode } from 'react'
import type { TextProps } from 'react-native'
import { botItemReferenceNumber } from '../../../../../src/shared/bots/items/bot-item-references'
import {
  botWorkTopicOfLink,
  type BotWorkTopic
} from '../../../../../src/shared/bots/settings/bot-work-intro'
import { openExternalLink } from '../../../platform/external-links/external-link'
import type { FileLinkExists } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import {
  detectedFilePathLinks,
  detectFilePathSegments,
  isFilePathCodeSpan,
  resolveFilePathCodeSpan
} from '../links/markdown-file-path-detection'
import { parseMarkdownDocLinkHref } from '../../../../../src/shared/markdown/markdown-doc-links'
import type { MobileMarkdownDocLinks } from '../links/mobile-markdown-links-context'
import { routeMarkdownHref } from '../links/markdown-href-routing'
import type { MarkdownStyles, MarkdownTone } from '../mobile-markdown-styles'
import { MarkdownText } from '../mobile-markdown-text'
import { inlineLabel } from './mobile-markdown-plain-text'
import { MobileMarkdownMath } from '../math/MobileMarkdownMath'
import { LINK_UNDERLINE } from '../mobile-markdown-link-underline'
import type { MobileMarkdownWordFade } from './mobile-markdown-word-fade'
import { fadeInSpan } from './mobile-markdown-fade-in'

export type MarkdownInlineContext = {
  // File targets call this when viewer exists; omit to keep paths plain.
  onOpenFile?: (pathText: string, anchor?: string) => void
  // `item:<n>` links call this in a bot's chat; omit to keep them words.
  onOpenItem?: (number: number) => void
  // Orca's own link to the chat's bot's settings calls this; omit to keep it words.
  onOpenBotSettings?: (topic: BotWorkTopic) => void
  // Web links other than mail go here; the screen decides where they open.
  onOpenLink: (url: string) => void
  /** Where `[[wikilinks]]` lead; omit where they stay text. */
  docLinks?: MobileMarkdownDocLinks
  /** In-page links (`#install`) call this with the id; omit where the text cannot scroll to it. */
  onOpenAnchor?: (anchor: string) => void
  /** Every file link to draw is already in the tree (authored or host-confirmed); draw no others. */
  filePathsLinkedInTree?: boolean
  /** Whether a path the phone detects here exists; without it every detected path links. */
  detectedFileExists?: FileLinkExists
  tone: MarkdownTone
  styles: MarkdownStyles
  textScale: number
  /** Chat text: desktop chat's math delimiters and sizes; otherwise GitHub's. */
  chatMath: boolean
  /** The text drawn in the last fade window of growing text, which fades in as it mounts. */
  fade?: MobileMarkdownWordFade
}

type SpanStyle = TextProps['style']

// Send web/mail links to system handler; desktop-compatible file:/scheme-less targets go to onOpenFile.
export function openMarkdownHref(
  href: string,
  ctx: Pick<
    MarkdownInlineContext,
    'onOpenFile' | 'onOpenItem' | 'onOpenBotSettings' | 'onOpenLink' | 'onOpenAnchor' | 'chatMath'
  >
): void {
  const route = routeMarkdownHref(href, ctx.chatMath)
  if (route.kind === 'none' && href.startsWith('#')) {
    ctx.onOpenAnchor?.(href.slice(1))
    return
  }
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
    if (route.anchor) {
      ctx.onOpenFile(route.pathText, route.anchor)
    } else {
      ctx.onOpenFile(route.pathText)
    }
  }
  if (route.kind === 'item') {
    ctx.onOpenItem?.(route.number)
  }
  if (route.kind === 'bot-settings') {
    ctx.onOpenBotSettings?.(route.topic)
  }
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
    LINK_UNDERLINE,
    ctx.tone.link,
    ctx.styles.inlineCodeLink
  ]
}

/** `text`, which starts at `start` in the drawing, with each step's part of it from the fade's
 *  start on as a span keyed by where that step starts, so it keeps its span, and its fade plays
 *  once, as later steps arrive. */
function fadingSteps(
  text: string,
  start: number,
  fade: MobileMarkdownWordFade,
  key: string
): ReactNode {
  const { steps } = fade
  const end = start + text.length
  if (!fadeInSpan || end <= steps[0]!) {
    return text
  }
  const pieces: ReactNode[] = []
  let at = start
  for (const [index, step] of steps.entries()) {
    const to = Math.min(steps[index + 1] ?? end, end)
    if (to <= at) {
      continue
    }
    if (step > at) {
      pieces.push(text.slice(at - start, step - start))
      at = step
    }
    pieces.push(fadeInSpan(text.slice(at - start, to - start), `${key}~${step}`))
    at = to
  }
  return pieces
}

// A plain text run, with tappable file paths split out when onOpenFile is provided.
function renderTextRun(
  text: string,
  key: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle,
  /** Where the text starts in the drawing, when it reaches into the fade. */
  fadeStart: number | undefined
): ReactNode {
  const { onOpenFile, filePathsLinkedInTree, detectedFileExists, fade } = ctx
  const segments = onOpenFile && !filePathsLinkedInTree ? detectFilePathSegments(text) : null
  if (!segments || (segments.length === 1 && segments[0]!.type === 'text')) {
    return fade && fadeStart !== undefined ? fadingSteps(text, fadeStart, fade, key) : text
  }
  let end = fadeStart ?? 0
  return segments.map((segment, segmentIndex) => {
    const start = end
    end += segment.value.length
    if (
      segment.type === 'file' &&
      detectedFilePathLinks(segment.value, segment.path, detectedFileExists)
    ) {
      const link = (
        <MarkdownText
          key={`${key}:${segmentIndex}`}
          style={fileLinkStyle(ctx, outer)}
          onPress={() => onOpenFile?.(segment.path)}
        >
          {segment.value}
        </MarkdownText>
      )
      return fade && fadeStart !== undefined && start >= fade.steps[0]! && fadeInSpan
        ? fadeInSpan(link, `${key}:${segmentIndex}~`)
        : link
    }
    return (
      <Fragment key={`${key}:${segmentIndex}`}>
        {fade && fadeStart !== undefined
          ? fadingSteps(segment.value, start, fade, `${key}:${segmentIndex}`)
          : segment.value}
      </Fragment>
    )
  })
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
      style={
        path ? fileLinkStyle(ctx, outer) : [outer, ctx.styles.link, LINK_UNDERLINE, ctx.tone.link]
      }
      onPress={() => openMarkdownHref(url, ctx)}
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
  onPress?: () => void,
  fades = false
): ReactNode {
  const size =
    ctx.textScale !== 1 ? { fontSize: ctx.styles.inlineCode.fontSize * ctx.textScale } : null
  const style = [outer, ctx.styles.inlineCode, size, ctx.tone.inlineCode]
  // Code that opens something keeps the code face; its underline says it opens, so the fill goes.
  const span = onPress ? (
    <MarkdownText key={key} style={fileLinkStyle(ctx, outer)} onPress={onPress}>
      {code}
    </MarkdownText>
  ) : (
    <MarkdownText key={key} style={style}>
      {code}
    </MarkdownText>
  )
  // A new span fades as a whole, its fill with it.
  return fades && fadeInSpan ? fadeInSpan(span, `${key}~`) : span
}

function renderPhrasing(
  node: PhrasingContent,
  key: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  switch (node.type) {
    case 'text':
      return (
        <Fragment key={key}>
          {renderTextRun(node.value, key, ctx, outer, ctx.fade?.starts.get(node))}
        </Fragment>
      )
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
    case 'inlineCode': {
      const start = ctx.fade?.starts.get(node)
      const fades = start !== undefined && start >= ctx.fade!.steps[0]!
      const target =
        ctx.onOpenFile && !ctx.filePathsLinkedInTree ? resolveFilePathCodeSpan(node.value) : null
      return target && detectedFilePathLinks(node.value, target, ctx.detectedFileExists)
        ? renderInlineCode(key, node.value, ctx, outer, () => ctx.onOpenFile?.(target), fades)
        : renderInlineCode(key, node.value, ctx, outer, undefined, fades)
    }
    case 'link': {
      const docLinks = ctx.docLinks
      const docTarget = docLinks ? parseMarkdownDocLinkHref(node.url) : null
      if (docLinks && docTarget !== null) {
        return (
          <MarkdownText
            key={key}
            style={[
              outer,
              ctx.styles.link,
              LINK_UNDERLINE,
              docLinks.opens(docTarget) ? ctx.tone.link : ctx.styles.brokenDocLink
            ]}
            onPress={() => docLinks.open(docTarget)}
          >
            {inlineLabel(node)}
          </MarkdownText>
        )
      }
      const only = node.children.length === 1 ? node.children[0] : undefined
      // `item:<n>` where nothing opens items stays words, as desktop draws it.
      const inert =
        (!ctx.onOpenItem && botItemReferenceNumber(node.url) !== null) ||
        (!ctx.onOpenBotSettings && botWorkTopicOfLink(node.url) !== null)
      if (only?.type === 'inlineCode') {
        return renderInlineCode(
          key,
          only.value,
          ctx,
          outer,
          inert ? undefined : () => openMarkdownHref(node.url, ctx)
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
