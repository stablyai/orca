import { GitHubBodyImageUrlsContext } from './comment-markdown-github-image-urls'
import { WORD_GROUP_TAG, type MarkdownFadeHold } from './comment-markdown-word-fade'
import React from 'react'
import {
  CommentMarkdownMermaidContext,
  CommentMarkdownMermaidSourceContext,
  type MermaidDrawnSourceRenderer
} from './comment-markdown-mermaid-policy'
import type { Components, Options as MarkdownOptions } from 'react-markdown'
import {
  commentMarkdownSanitizeSchema,
  commentMarkdownAllowedTagNames
} from '../../../../shared/markdown/comment-markdown-sanitize-schema'
import { commentMarkdownUrlTransform } from './comment-markdown-sanitize'
import {
  commentMarkdownRemarkPlugins as remarkPlugins,
  doubleTildeStrikethrough
} from '../../../../shared/markdown/comment-markdown-remark-plugins'
import { remarkChatMath } from '../../../../shared/markdown/chat-markdown-math'
import { remarkLiteralPathUnderscores } from '#shared/markdown/remark-literal-path-underscores'
import { remarkSpacedFileDestinations } from '../../../../shared/markdown/remark-spaced-file-destinations'
import { remarkWindowsPaths } from '../../../../shared/markdown/remark-windows-paths'
import { copyChatMathSelection } from './chat-markdown-math-selection'
import rehypeRaw from 'rehype-raw'
import { remarkPlainParagraph } from './remark-plain-paragraph'
import rehypeSanitize, { type Options as SanitizeSchema } from 'rehype-sanitize'
import { cn } from '@/lib/class-names'
import {
  selectCommentMarkdownComponents,
  type CommentMarkdownLinkClickHandler,
  type DocumentCodeBlockRenderer
} from './comment-markdown-element-renderers'
import {
  linkNativeChatFilePaths,
  type FileLinkExists
} from '../../../../shared/native-chat/file-access/native-chat-file-link-tree'
import { CommentMarkdownBlockLineContext } from './comment-markdown-code-renderers'
import { MARKDOWN_CLOSING_FENCE, remarkMarkdownClosingFence } from './comment-markdown-code-fence'
import { htmlRendersAsText } from '../../../../shared/markdown/comment-markdown-unknown-html-as-text'
import {
  commentMarkdownRehypePlugins,
  remarkChatTagNames,
  remarkUnsupportedHtml
} from '../../../../shared/markdown/chat-markdown-pipeline'
import { CommentMarkdownWords } from './CommentMarkdownWords'
import { rehypeTaskCheckboxGap } from './markdown-text-direction'
import { runawayMarkdownListText } from './markdown-runaway-list'
import {
  MemoizedMarkdown,
  useMarkdownBlocks,
  markdownBlockContent
} from './comment-markdown-block-pipeline'
import {
  linkGitHubReferences,
  type GitHubRepoReference
} from '../../../../shared/github/markdown/github-reference-links'

type MarkdownPlugins = NonNullable<MarkdownOptions['rehypePlugins']>
type RemarkPlugins = NonNullable<MarkdownOptions['remarkPlugins']>
type UrlTransform = NonNullable<MarkdownOptions['urlTransform']>

const commentMarkdownFileUriUrlTransform: UrlTransform = (value, key, node) => {
  if (key === 'href' && node?.tagName === 'a' && value.trim().toLowerCase().startsWith('file:')) {
    return value
  }
  return commentMarkdownUrlTransform(value, key, node)
}

function remarkNativeChatFileLinks(
  exists: FileLinkExists,
  windowsHost: boolean,
  rootName: string | undefined
): () => (tree: Parameters<typeof linkNativeChatFilePaths>[0]) => void {
  // Host Find sees the whole text run before desktop file checks split it into anchors.
  return () => (tree) =>
    linkNativeChatFilePaths(tree, exists, windowsHost, rootName, (children) => ({
      type: 'nativeChatFileText',
      data: { hName: 'span', hProperties: { dataNativeChatFileText: '' } },
      children
    }))
}

export function remarkGitHubReferences(
  defaultRepo: GitHubRepoReference | null
): () => (tree: Parameters<typeof linkGitHubReferences>[0]) => void {
  return () => (tree) => linkGitHubReferences(tree, defaultRepo)
}

const unknownHtmlRendersAsText = (html: string): boolean =>
  htmlRendersAsText(html, commentMarkdownAllowedTagNames)

const rehypePlugins: MarkdownPlugins = [...commentMarkdownRehypePlugins, rehypeTaskCheckboxGap]

/** Keep extensions stable per surface; new objects rebuild components and remount their contents. */
export type CommentMarkdownExtension = {
  remarkPlugins: RemarkPlugins
  /** Use the settled text to select a stable plugin for each block's starting line. */
  blockRemarkPluginForPrefix?: (
    settledPrefix: string
  ) => ((blockLine: number) => RemarkPlugins[number] | undefined) | undefined
  /** Run on the sanitized HTML tree, raw HTML included. */
  rehypePlugins?: MarkdownPlugins
  /** Extra flow syntax requires one of these markers; omitted means unknown grammar. */
  extraFlowSyntaxMarkers?: readonly string[]
  sanitizeAttributes: Record<string, readonly string[]>
  components: Components
}

function extensionRehypePlugins(
  extension: CommentMarkdownExtension | undefined,
  trackCodeFences: boolean
): MarkdownPlugins {
  const attributes: NonNullable<SanitizeSchema['attributes']> = {
    ...commentMarkdownSanitizeSchema.attributes
  }
  for (const [tagName, names] of Object.entries(extension?.sanitizeAttributes ?? {})) {
    attributes[tagName] = [...(attributes[tagName] ?? []), ...names]
  }
  if (trackCodeFences) {
    attributes.code = [...(attributes.code ?? []), MARKDOWN_CLOSING_FENCE]
  }
  return [
    rehypeRaw,
    [rehypeSanitize, { ...commentMarkdownSanitizeSchema, attributes }],
    // Split checkbox whitespace before extensions run so emoji word-fade offsets stay tied to the tail text node.
    rehypeTaskCheckboxGap,
    ...(extension?.rehypePlugins ?? [])
  ]
}

type CommentMarkdownProps = React.ComponentPropsWithoutRef<'div'> & {
  content: string
  bodyImageUrls?: Readonly<Record<string, string>>
  math?: boolean
  variant?: 'compact' | 'document'
  githubRepo?: GitHubRepoReference | null
  linkQualifiedGitHubReferences?: boolean
  onLinkClick?: CommentMarkdownLinkClickHandler
  allowFileUriLinks?: boolean
  /** Turns detected file paths into links, keeping only those this confirms exist. */
  fileLinkExists?: FileLinkExists
  /** Detected file paths are read as Windows paths; POSIX when unset. */
  fileLinkWindowsHost?: boolean
  /** The folder name detected relative paths resolve from. */
  fileLinkRootName?: string
  expandImages?: boolean
  renderCodeBlock?: DocumentCodeBlockRenderer
  renderMermaid?: boolean
  /** Keeps a fence's source until its diagram is drawn, then draws this under the diagram. */
  renderDrawnMermaidSource?: MermaidDrawnSourceRenderer
  /** The content is still being appended to: render it block by block, so each
   *  append re-renders only the last block, and close markup its end leaves open.
   *  The block-by-block render stays on once seen. */
  growing?: boolean
  /** Content offset where arriving words start; words from it on get their own `data-word`
   *  element, for a stylesheet to fade in. */
  fadeFrom?: number
  /** Selected fading words, whose groups keep their word elements while the window moves past. */
  fadeHold?: MarkdownFadeHold
  extension?: CommentMarkdownExtension
  /** Show unsupported HTML literally. Chat also keeps names of unpaired tags in prose. */
  htmlAsText?: 'unknown' | 'unpaired'
  /** GitHub's ~strike~, dropped `\` in `C:\app\.env`, `src/__tests__/` bold: off for agent text. */
  singleTildeStrikethrough?: boolean
}

// Why forwardRef + rest props: Radix's HoverCardTrigger asChild merges a ref
// and event handlers (onPointerEnter, onPointerLeave, data-state, etc.) onto
// the child. Without forwarding both, the hover card cannot open or position.
const CommentMarkdown = React.memo(
  React.forwardRef<HTMLDivElement, CommentMarkdownProps>(function CommentMarkdown(
    {
      content,
      bodyImageUrls,
      math = false,
      className,
      variant = 'compact',
      githubRepo,
      linkQualifiedGitHubReferences,
      onLinkClick,
      allowFileUriLinks = false,
      fileLinkExists,
      fileLinkWindowsHost = false,
      fileLinkRootName,
      expandImages = false,
      renderCodeBlock,
      renderMermaid = true,
      renderDrawnMermaidSource,
      growing = false,
      fadeFrom,
      fadeHold,
      extension,
      onCopy,
      htmlAsText,
      singleTildeStrikethrough = true,
      ...rest
    },
    ref
  ) {
    const baseComponents = React.useMemo(
      () =>
        selectCommentMarkdownComponents({
          variant,
          onLinkClick,
          renderCodeBlock,
          expandImages
        }),
      [expandImages, renderCodeBlock, variant, onLinkClick]
    )
    const components = React.useMemo<Components>(
      () => ({
        ...baseComponents,
        ...extension?.components,
        [WORD_GROUP_TAG]: CommentMarkdownWords
      }),
      [baseComponents, extension]
    )
    const trackCodeFences = renderCodeBlock !== undefined && variant === 'document'
    const activeRehypePlugins = React.useMemo<MarkdownPlugins>(
      () =>
        extension || trackCodeFences
          ? extensionRehypePlugins(extension, trackCodeFences)
          : rehypePlugins,
      [extension, trackCodeFences]
    )
    // The file and reference links change only the parsed tree, so a new answer about which files
    // exist keeps the parser and every block it has read.
    const grammar = React.useMemo<Record<'start' | 'end' | 'last' | 'all', RemarkPlugins>>(() => {
      const start: RemarkPlugins = singleTildeStrikethrough
        ? remarkPlugins
        : [
            ...remarkPlugins,
            doubleTildeStrikethrough,
            remarkSpacedFileDestinations,
            remarkWindowsPaths,
            remarkLiteralPathUnderscores
          ]
      const end: RemarkPlugins = [
        ...(math ? [remarkChatMath] : []),
        ...(trackCodeFences ? [remarkMarkdownClosingFence] : []),
        ...(extension?.remarkPlugins ?? [])
      ]
      const last: RemarkPlugins =
        extension?.remarkPlugins.length && !extension.extraFlowSyntaxMarkers
          ? []
          : [[remarkPlainParagraph, { markers: extension?.extraFlowSyntaxMarkers }]]
      return { start, end, last, all: [...start, ...end, ...last] }
    }, [extension, math, trackCodeFences, singleTildeStrikethrough])
    const baseRemarkPlugins = React.useMemo<RemarkPlugins>(
      () => [
        ...grammar.start,
        ...(fileLinkExists
          ? [remarkNativeChatFileLinks(fileLinkExists, fileLinkWindowsHost, fileLinkRootName)]
          : []),
        ...grammar.end,
        ...(githubRepo || linkQualifiedGitHubReferences
          ? [remarkGitHubReferences(githubRepo ?? null)]
          : []),
        ...grammar.last
      ],
      [
        grammar,
        fileLinkExists,
        fileLinkRootName,
        fileLinkWindowsHost,
        githubRepo,
        linkQualifiedGitHubReferences
      ]
    )
    const activeRemarkPlugins = React.useMemo(
      () => (htmlAsText ? [remarkUnsupportedHtml, ...baseRemarkPlugins] : baseRemarkPlugins),
      [baseRemarkPlugins, htmlAsText]
    )
    // A streaming opener may still receive a closer. Keep the parser and unrelated blocks stable.
    const settledTagPlugins = React.useMemo(
      () => (htmlAsText === 'unpaired' ? [remarkChatTagNames, ...baseRemarkPlugins] : undefined),
      [baseRemarkPlugins, htmlAsText]
    )
    const plainText = React.useMemo(() => runawayMarkdownListText(content), [content])
    const { blocks, repaired } = useMarkdownBlocks(
      plainText ? '' : content,
      growing,
      math,
      grammar.all,
      extension,
      htmlAsText ? unknownHtmlRendersAsText : undefined
    )
    const settledPrefix =
      extension?.blockRemarkPluginForPrefix && blocks.length > 1
        ? content.slice(0, blocks.at(-1)!.start)
        : ''
    const blockRemarkPluginForLine = React.useMemo(
      () => (settledPrefix ? extension?.blockRemarkPluginForPrefix?.(settledPrefix) : undefined),
      [extension, settledPrefix]
    )
    return (
      <GitHubBodyImageUrlsContext.Provider value={bodyImageUrls}>
        <CommentMarkdownMermaidContext.Provider value={renderMermaid}>
          <CommentMarkdownMermaidSourceContext.Provider value={renderDrawnMermaidSource ?? null}>
            <div
              ref={ref}
              className={cn(
                // Descendant pre/code selectors outrank inline-code pill utilities to reset block-code styling.
                '[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:rounded-none',
                'min-w-0 max-w-full [overflow-wrap:anywhere]',
                plainText && 'whitespace-pre-wrap',
                className
              )}
              onCopy={(event) => {
                onCopy?.(event)
                if (math && !event.defaultPrevented) {
                  copyChatMathSelection(event)
                }
              }}
              {...rest}
            >
              {plainText?.map(({ start, text }) => (
                <div key={start}>{text}</div>
              ))}
              {blocks.map((block, index) => {
                // Only blocks reaching into the fade window or a held selection fade; earlier ones
                // stay memoized and plain.
                const blockEnd = block.start + block.text.length
                const held =
                  fadeHold !== undefined && fadeHold.from < blockEnd && fadeHold.to > block.start
                // A held block the window has passed keeps one value, so its memo holds.
                const blockFadeFrom =
                  fadeFrom !== undefined && (fadeFrom < blockEnd || held)
                    ? Math.min(block.text.length, Math.max(0, fadeFrom - block.start))
                    : undefined
                const displayed = repaired && index === blocks.length - 1 ? repaired : block
                return (
                  <CommentMarkdownBlockLineContext.Provider key={block.start} value={block.line}>
                    <MemoizedMarkdown
                      block={displayed.tree ? displayed : undefined}
                      blockRemarkPlugin={blockRemarkPluginForLine?.(block.line)}
                      remarkPlugins={
                        settledTagPlugins && !growing && displayed.text.includes('<')
                          ? settledTagPlugins
                          : activeRemarkPlugins
                      }
                      rehypePlugins={activeRehypePlugins}
                      math={math}
                      fadeFrom={blockFadeFrom}
                      fadeSettled={!held && index < blocks.length - 1}
                      fadeBase={block.start}
                      authoredCodeFenceSource={trackCodeFences ? block.text : undefined}
                      {...(held
                        ? {
                            fadeHoldFrom: fadeHold.from - block.start,
                            fadeHoldTo: fadeHold.to - block.start
                          }
                        : {})}
                      components={components}
                      urlTransform={
                        allowFileUriLinks
                          ? commentMarkdownFileUriUrlTransform
                          : commentMarkdownUrlTransform
                      }
                    >
                      {markdownBlockContent(displayed)}
                    </MemoizedMarkdown>
                  </CommentMarkdownBlockLineContext.Provider>
                )
              })}
            </div>
          </CommentMarkdownMermaidSourceContext.Provider>
        </CommentMarkdownMermaidContext.Provider>
      </GitHubBodyImageUrlsContext.Provider>
    )
  })
)

export default CommentMarkdown
