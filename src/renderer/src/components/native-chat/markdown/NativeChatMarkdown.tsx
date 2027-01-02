import {
  Children,
  cloneElement,
  isValidElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode
} from 'react'
import CommentMarkdown, {
  type CommentMarkdownExtension
} from '@/components/comment-markdown/CommentMarkdown'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { createDocumentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import {
  MarkdownList,
  MarkdownListItem,
  markdownNodeDirection
} from '@/components/comment-markdown/markdown-text-direction'
import { cn } from '@/lib/class-names'
import { remarkCodexFileCitations } from '#shared/markdown/remark-codex-file-citations'
import { rehypeChatEmojiShortcodes } from '#shared/markdown/rehype-chat-emoji-shortcodes'
import { withoutPendingCodexAutomationCard } from '../../../../../shared/agent-session/view/messages/codex-automation-cards'
import { withoutPendingNativeChatVisualDirectiveTail } from '../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import { NativeChatMarkdownCodeBlockContext } from './native-chat-markdown-code-block-context'
import { useNativeChatVisualMarkdownExtension } from '../media/visuals/native-chat-visual-markdown-extension'
import {
  useNativeChatFileLinkExists,
  useNativeChatFileLinkWindowsHost,
  useNativeChatFileLinkRootName
} from '../links/actions/use-native-chat-file-link-existence'
import {
  NativeChatMarkdownImageLinkContext,
  NativeChatMarkdownImage
} from '../media/images/NativeChatMarkdownImage'
import { NativeChatDeferredMarkdownImage } from '../media/images/NativeChatDeferredMarkdownImage'
import {
  CommentMarkdownCarouselImageContext,
  type CommentMarkdownCarouselImageRenderer
} from '@/components/comment-markdown/comment-markdown-code-renderers'
import {
  NATIVE_CHAT_PREVIEWED_LINK_PROPERTY,
  remarkNativeChatFileDestinations
} from './native-chat-markdown-file-destinations'
import { isBoldOnlyParagraph } from './native-chat-bold-paragraph'
import { useNativeChatInsightQuotes, withInsightCallouts } from './native-chat-insight-callout'
import { remarkNativeChatListItemNumbers } from './native-chat-markdown-list-item-numbers'
import { withCallerExtension } from './native-chat-markdown-caller-extension'
import { createNativeChatItemLinkExtension } from './native-chat-markdown-item-links'
import { NativeChatLinkPeek } from '../links/previews/NativeChatLinkPeek'
import {
  createNativeChatMentionExtension,
  NativeChatInvocationsContext,
  NativeChatMentionEveryoneContext,
  NativeChatMentionNamesContext,
  NativeChatSlackPeopleContext,
  withBoundBotMentions
} from '../native-chat-markdown-mentions'
import type { ChatPeople } from '#shared/connectors/slack-mention-tokens'
import type { NativeChatInvocations } from '#shared/native-chat/input/commands/native-chat-invocation-tokens'
import { NativeChatLinkPeekContext } from '../links/previews/native-chat-link-peek-context'
import { useNativeChatLinkClick } from '../links/actions/native-chat-link-click-context'
import { renderNativeChatFindDrawnSource } from '../viewport/find/NativeChatFindDrawnSource'
import { withImageTags } from './native-chat-image-tags'
import './native-chat-markdown.css'

/** Existing words stay opaque when a reply first starts growing. */
function useWordFadeArmed(fading: boolean): boolean {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!fading) {
      setArmed(false)
      return
    }
    const frame = requestAnimationFrame(() => setArmed(true))
    return () => cancelAnimationFrame(frame)
  }, [fading])
  return armed && fading
}

type NativeChatMarkdownProps = Omit<
  ComponentProps<typeof CommentMarkdown>,
  | 'fileLinkExists'
  | 'fileLinkWindowsHost'
  | 'fileLinkRootName'
  | 'onLinkClick'
  | 'allowFileUriLinks'
  | 'singleTildeStrikethrough'
> & {
  /** Underline file paths in the text that exist in the chat's workspace, when the chat can open them. */
  linkifyFilePaths?: boolean
  visualMessageId?: string
  /** The chat whose folder holds the text's pages, when it isn't the one shown. */
  visualSessionId?: string
  /** The text is still arriving: it renders block by block, so an append re-parses only its tail. */
  streaming?: boolean
  /** The transcript row's identity, so reader choices inside the text outlive the row's mount. */
  rowKey?: string
  imageCount?: number
  /** The content is a Slack message's drawn form: its mention links draw as mentions. */
  slackMentions?: boolean
  /** A person's own message: the commands and skills it invokes draw as chips. */
  chipInvocations?: boolean
  /** False keeps the fade's word elements (a held selection's) but animates nothing. */
  fadeAnimates?: boolean
  /** False keeps Markdown images and embedded media as links instead of auto-loading URLs. */
  renderImages?: boolean
  /** False reads GitHub text by GitHub's rules: no chat mentions, callouts, carousels or `file:` links. */
  chatSyntax?: boolean
}

const NO_CHAT_SYNTAX: CommentMarkdownExtension = {
  remarkPlugins: [],
  extraFlowSyntaxMarkers: [],
  sanitizeAttributes: {},
  components: {}
}

const NO_NAMES: readonly string[] = []

const renderNativeChatCarouselImage: CommentMarkdownCarouselImageRenderer = (image) => (
  <NativeChatMarkdownImage src={image.src} alt={image.alt} />
)

type NativeChatMentionOptions = {
  names: readonly string[] | null
  everyone: boolean
  slackMentions: boolean
  slackPeople: ChatPeople | null
  invocations: NativeChatInvocations | null
}

/** Every chat surface rewrites `file:` destinations before sanitize can drop them. */
function withFileDestinations(
  visualExtension: CommentMarkdownExtension | undefined,
  {
    names: mentionNames,
    everyone,
    slackMentions,
    slackPeople,
    invocations
  }: NativeChatMentionOptions
): CommentMarkdownExtension {
  const names = mentionNames ?? (slackMentions || slackPeople || invocations ? NO_NAMES : null)
  const mentions = names
    ? createNativeChatMentionExtension(
        names,
        everyone && names.length > 0,
        slackMentions,
        slackPeople,
        invocations
      )
    : null
  // Mentions draw their spans over a visual's, as the merge below already lets them.
  const items = createNativeChatItemLinkExtension(
    mentions?.components.span ?? visualExtension?.components.span
  )
  return {
    remarkPlugins: [
      ...(visualExtension?.remarkPlugins ?? []),
      remarkCodexFileCitations,
      remarkNativeChatFileDestinations,
      ...(mentions?.remarkPlugins ?? []),
      ...items.remarkPlugins
    ],
    blockRemarkPluginForPrefix: visualExtension?.blockRemarkPluginForPrefix,
    rehypePlugins: [...(visualExtension?.rehypePlugins ?? []), rehypeChatEmojiShortcodes],
    extraFlowSyntaxMarkers: visualExtension?.remarkPlugins.length
      ? visualExtension.extraFlowSyntaxMarkers
      : [],
    sanitizeAttributes: {
      ...visualExtension?.sanitizeAttributes,
      ...mentions?.sanitizeAttributes,
      a: [NATIVE_CHAT_PREVIEWED_LINK_PROPERTY, 'dataGithubRef'],
      span: [
        'dataNativeChatFileText',
        ...(visualExtension?.sanitizeAttributes.span ?? []),
        ...(mentions?.sanitizeAttributes.span ?? []),
        ...(items.sanitizeAttributes.span ?? [])
      ]
    },
    components: { ...visualExtension?.components, ...mentions?.components, ...items.components }
  }
}

type MarkdownElementProps = { node?: { tagName: string }; children?: ReactNode }

function containsImage(children: ReactNode): boolean {
  return Children.toArray(children).some(
    (child) =>
      isValidElement<MarkdownElementProps>(child) &&
      (child.props.node?.tagName === 'img' || containsImage(child.props.children))
  )
}

// A heading gets twice the 10px block gap above it and just the block gap under it, so it reads as
// the start of what follows: blocks with wider margins (tables, code, quotes, headings) take the
// block gap after a heading. Paragraphs and lists keep theirs, so item cards' denser heading
// overrides space as before. Blocks are named because a `+ *` rule costs Blink style invalidation.
const HEADING_SPACING =
  'mt-5 mb-2.5 font-semibold first:mt-0 [&+:is(div,pre,blockquote,hr,h1,h2,h3,h4,h5,h6)]:mt-2.5'

// Agents often title a section with a bold-only line. A top-level one spaces like a heading once a
// block follows it (so a streaming "**Note:**" doesn't jump) and stays tight under a heading or
// another bold line. `:where` keeps its weight low so cards' own paragraph margins still win.
const PARAGRAPH_SPACING = 'native-chat-p my-2.5 first:mt-0 last:mb-0'
const BOLD_LINE_HEADING_SPACING = `${PARAGRAPH_SPACING} [:where(.native-chat-markdown)>&:where(:not(:first-child,:last-child,:is(h1,h2,h3,h4,h5,h6,[data-bold-line])+[data-bold-line]))]:mt-5 [:where(.native-chat-markdown)>&+:is(div,pre,blockquote,hr,h1,h2,h3,h4,h5,h6)]:mt-2.5`

function nativeChatHeading(
  Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6',
  className = HEADING_SPACING
): CommentMarkdownExtension['components']['h1'] {
  return ({ node, children }) => (
    <Tag dir={markdownNodeDirection(node)} className={className}>
      {children}
    </Tag>
  )
}

// The chat's own text blocks: list items take the paragraphs' line height (the shared comment
// renderer gives them leading-relaxed), 10px between blocks and 3px between items at 13px.
const NATIVE_CHAT_TEXT_BLOCK_COMPONENTS: CommentMarkdownExtension['components'] = {
  h1: nativeChatHeading('h1', `${HEADING_SPACING} leading-tight`),
  h2: nativeChatHeading('h2', `${HEADING_SPACING} leading-tight`),
  h3: nativeChatHeading('h3', `${HEADING_SPACING} leading-tight`),
  h4: nativeChatHeading('h4'),
  h5: nativeChatHeading('h5'),
  h6: nativeChatHeading('h6'),
  p: ({ node, children }) => {
    const boldLine = isBoldOnlyParagraph(node)
    return (
      <p
        dir={markdownNodeDirection(node)}
        className={boldLine ? BOLD_LINE_HEADING_SPACING : PARAGRAPH_SPACING}
        data-bold-line={boldLine ? '' : undefined}
      >
        {children}
      </p>
    )
  },
  ul: ({ node, children }) => (
    <MarkdownList tag="ul" node={node} className="my-2.5 ms-5 list-disc space-y-0.75">
      {children}
    </MarkdownList>
  ),
  ol: ({ node, children, start }) => (
    <MarkdownList
      tag="ol"
      node={node}
      start={start}
      className="my-2.5 ms-5 list-decimal space-y-0.75"
    >
      {children}
    </MarkdownList>
  ),
  li: ({ node, children, value }) => (
    <MarkdownListItem node={node} value={value} className="[&>input]:pointer-events-none">
      {children}
    </MarkdownListItem>
  )
}

function NativeChatMarkdownImageFallback({
  src,
  alt,
  Anchor
}: {
  src?: string
  alt?: string
  Anchor: CommentMarkdownExtension['components']['a']
}): React.JSX.Element | null {
  const insideLink = useContext(NativeChatMarkdownImageLinkContext) !== undefined
  if (!src) {
    return alt ? <span>{alt}</span> : null
  }
  const label = alt || src
  if (insideLink) {
    return <span>{label}</span>
  }
  return typeof Anchor === 'function' ? (
    <Anchor href={src}>{label}</Anchor>
  ) : (
    <a href={src}>{label}</a>
  )
}

function createNativeChatImageExtension(
  visualExtension: CommentMarkdownExtension | undefined,
  onLinkClick: CommentMarkdownLinkClickHandler | undefined,
  mentions: NativeChatMentionOptions,
  renderImages: boolean,
  chatSyntax: boolean,
  documentVariant: boolean
): CommentMarkdownExtension {
  const Anchor = createDocumentCommentMarkdownComponents(onLinkClick, undefined, renderImages).a
  const chat = chatSyntax ? withFileDestinations(visualExtension, mentions) : NO_CHAT_SYNTAX
  const base = documentVariant && chatSyntax ? withInsightCallouts(chat) : chat
  return {
    ...base,
    ...(documentVariant
      ? {
          remarkPlugins: [...base.remarkPlugins, remarkNativeChatListItemNumbers],
          sanitizeAttributes: { ...base.sanitizeAttributes, li: ['value'] }
        }
      : {}),
    components: {
      ...(documentVariant ? NATIVE_CHAT_TEXT_BLOCK_COMPONENTS : {}),
      ...base.components,
      img: ({ src, alt }) =>
        renderImages ? (
          <NativeChatDeferredMarkdownImage src={src} alt={alt} />
        ) : (
          <NativeChatMarkdownImageFallback src={src} alt={alt} Anchor={Anchor} />
        ),
      a: (props) => {
        const renderAnchor = (children: ReactNode): ReactNode => {
          const anchor =
            typeof Anchor === 'function' ? (
              <Anchor {...props}>{children}</Anchor>
            ) : (
              <a href={props.href}>{children}</a>
            )
          return documentVariant ? (
            <NativeChatLinkPeek
              href={props.href}
              markdownLink={props.node}
              imageShown={renderImages && 'data-native-chat-image-previewed' in props}
            >
              {anchor}
            </NativeChatLinkPeek>
          ) : (
            anchor
          )
        }
        if (!renderImages) {
          return renderAnchor(
            <NativeChatMarkdownImageLinkContext.Provider value={props.href ?? ''}>
              {props.children}
            </NativeChatMarkdownImageLinkContext.Provider>
          )
        }
        const renderChild = (child: ReactNode): ReactNode => {
          if (!isValidElement<MarkdownElementProps>(child) || !containsImage(child)) {
            return renderAnchor(child)
          }
          if (child.props.node?.tagName === 'img') {
            return (
              <NativeChatMarkdownImageLinkContext.Provider value={props.href}>
                <span data-native-chat-link-href={props.href}>{child}</span>
              </NativeChatMarkdownImageLinkContext.Provider>
            )
          }
          return cloneElement(child, {}, Children.map(child.props.children, renderChild))
        }
        return containsImage(props.children)
          ? Children.map(props.children, renderChild)
          : renderAnchor(props.children)
      }
    }
  }
}

export function NativeChatMarkdown({
  className,
  linkifyFilePaths = false,
  fadeFrom,
  visualMessageId,
  visualSessionId,
  streaming = false,
  growing = false,
  rowKey,
  content,
  variant,
  imageCount = 0,
  slackMentions = false,
  chipInvocations = false,
  fadeAnimates = true,
  renderImages = true,
  chatSyntax = true,
  extension: callerExtension,
  githubRepo: callerRepo,
  ...props
}: NativeChatMarkdownProps): React.JSX.Element {
  const onLinkClick = useNativeChatLinkClick()
  const wordFadeArmed = useWordFadeArmed(fadeFrom !== undefined && fadeAnimates)
  const visualExtension = useNativeChatVisualMarkdownExtension(visualMessageId, visualSessionId)
  const mentionNames = withBoundBotMentions(useContext(NativeChatMentionNamesContext), content)
  const everyone = useContext(NativeChatMentionEveryoneContext)
  // A Slack message's drawn form has its tokens drawn already.
  const chatSlackPeople = useContext(NativeChatSlackPeopleContext)
  const slackPeople = slackMentions ? null : chatSlackPeople
  const chatInvocations = useContext(NativeChatInvocationsContext)
  const invocations = chipInvocations ? chatInvocations : null
  const extension = useMemo(() => {
    const base = createNativeChatImageExtension(
      visualExtension,
      onLinkClick,
      { names: mentionNames, everyone, slackMentions, slackPeople, invocations },
      renderImages,
      chatSyntax,
      variant === 'document'
    )
    return withCallerExtension(imageCount ? withImageTags(base, imageCount) : base, callerExtension)
  }, [
    callerExtension,
    chatSyntax,
    imageCount,
    everyone,
    invocations,
    mentionNames,
    onLinkClick,
    renderImages,
    slackMentions,
    slackPeople,
    variant,
    visualExtension
  ])
  const fileLinkExists = useNativeChatFileLinkExists(
    linkifyFilePaths && onLinkClick !== undefined,
    streaming
  )
  const fileLinkWindowsHost = useNativeChatFileLinkWindowsHost()
  const fileLinkRootName = useNativeChatFileLinkRootName()
  const { githubRepo: chatRepo } = useContext(NativeChatLinkPeekContext)
  // Only the document variant's links can peek; bare #123 links follow it.
  const githubRepo = variant === 'document' ? chatRepo : null
  const contentGrowing = growing || streaming
  const cardContent = streaming ? withoutPendingCodexAutomationCard(content) : content
  const shownContent =
    visualExtension && streaming
      ? withoutPendingNativeChatVisualDirectiveTail(cardContent)
      : cardContent
  const quoted = useNativeChatInsightQuotes(shownContent, contentGrowing, fadeFrom)
  const shown = chatSyntax ? quoted : { content: shownContent, fadeFrom }
  const codeBlockContext = useMemo(
    () => ({ rowKey, growing: contentGrowing }),
    [rowKey, contentGrowing]
  )
  return (
    <NativeChatMarkdownCodeBlockContext.Provider value={codeBlockContext}>
      <CommentMarkdownCarouselImageContext.Provider
        value={renderImages && chatSyntax ? renderNativeChatCarouselImage : false}
      >
        <CommentMarkdown
          {...props}
          variant={variant}
          growing={contentGrowing}
          githubRepo={chatSyntax ? githubRepo?.referenceRepo : callerRepo}
          linkQualifiedGitHubReferences={chatSyntax && githubRepo?.linkQualifiedGitHubReferences}
          onLinkClick={onLinkClick}
          allowFileUriLinks={chatSyntax && onLinkClick !== undefined}
          content={shown.content}
          math
          extension={extension}
          fileLinkExists={fileLinkExists}
          fileLinkWindowsHost={fileLinkWindowsHost}
          fileLinkRootName={fileLinkRootName}
          fadeFrom={shown.fadeFrom}
          renderMermaid={!streaming}
          renderDrawnMermaidSource={renderNativeChatFindDrawnSource}
          htmlAsText={chatSyntax ? 'unpaired' : undefined}
          singleTildeStrikethrough={!chatSyntax}
          data-word-fade={wordFadeArmed ? '' : undefined}
          data-block-fade={wordFadeArmed && streaming ? '' : undefined}
          className={cn('native-chat-markdown', className)}
        />
      </CommentMarkdownCarouselImageContext.Provider>
    </NativeChatMarkdownCodeBlockContext.Provider>
  )
}
