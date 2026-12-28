import {
  Children,
  isValidElement,
  lazy,
  Suspense,
  useContext,
  useMemo,
  type ReactNode
} from 'react'
import type { Element } from 'hast'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  CommentMarkdownDocumentCode,
  CommentMarkdownDocumentPre
} from '@/components/comment-markdown/comment-markdown-code-renderers'
import type { DocumentCodeBlockRenderer } from '@/components/comment-markdown/comment-markdown-element-renderers'
import {
  CommentMarkdownClosingFenceContext,
  MARKDOWN_CLOSING_FENCE
} from '@/components/comment-markdown/comment-markdown-code-fence'
import { CommentMarkdownBlockLineContext } from '@/components/comment-markdown/comment-markdown-code-renderers'
import { NATIVE_CHAT_A2UI_FENCE_LANG } from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-fence'

// The info string's parameters ride the code node's meta: `a2ui theme=dark` overrides the chat
// theme for the surface, on either carrier. The pre unwraps, so the pre path reads it off the
// code child — the code component never runs there.
const FENCE_THEME = /(?:^|\s)theme=(light|dark)(?:\s|$)/

function fenceThemeOf(code: Element | undefined): 'light' | 'dark' | undefined {
  const meta = code?.properties?.meta ?? code?.data?.meta
  if (typeof meta !== 'string') {
    return undefined
  }
  const value = FENCE_THEME.exec(meta)?.[1]
  return value === 'light' || value === 'dark' ? value : undefined
}

/** The pre unwraps into the surface, so the pre path reaches the code node itself. */
function codeChildOf(pre: Element | undefined): Element | undefined {
  const child = pre?.children[0]
  return child?.type === 'element' ? child : undefined
}

// Segmented rendering shifts each top-level block to local line coordinates, so the claim key
// combines the block's start with the fence's local line — message-relative, like the code
// renderer's sourceLine.
function messageLineOf(blockStartLine: number, node: Element | undefined): number {
  return blockStartLine + (node?.position?.start.line ?? 1) - 1
}

// The host drags @a2ui/react and web_core's catalog stack; only a rendered fence loads it.
const A2uiSurfaceHost = lazy(() =>
  import('./A2uiSurfaceHost').then((module) => ({ default: module.A2uiSurfaceHost }))
)

/** Remark puts the info string's first word on the code element as a language class. */
function codeLanguage(className: string | undefined): string | undefined {
  return className?.match(/(?:^|\s)language-([^\s]+)/)?.[1]
}

function isA2uiCodeElement(
  child: unknown
): child is React.JSX.Element & { props: { className?: string; children?: ReactNode } } {
  return (
    isValidElement<{ className?: string }>(child) &&
    codeLanguage(child.props.className) === NATIVE_CHAT_A2UI_FENCE_LANG
  )
}

// The document renderer's closing-fence gate, same check: the remark plugin stamps the code
// element only when a closer exists, and the position check confirms it in the authored text.
// Valid JSON alone doesn't close a fence; an open stream's body must stay code.
function useA2uiFenceClosed(node: Element | undefined): boolean {
  const isConfirmed = useContext(CommentMarkdownClosingFenceContext)
  return (
    isConfirmed !== null &&
    node?.children[0]?.type === 'element' &&
    node.children[0].properties[MARKDOWN_CLOSING_FENCE] === 'true' &&
    isConfirmed(node.position)
  )
}

function createA2uiExtension(
  messageId: string,
  renderCodeBlock: DocumentCodeBlockRenderer | undefined
): CommentMarkdownExtension {
  function Pre({ node, children }: { node?: Element; children?: ReactNode }): React.JSX.Element {
    const fenceClosed = useA2uiFenceClosed(node)
    const blockStartLine = useContext(CommentMarkdownBlockLineContext)
    const basePre = (
      <CommentMarkdownDocumentPre renderCodeBlock={renderCodeBlock} node={node}>
        {children}
      </CommentMarkdownDocumentPre>
    )
    const child = Children.toArray(children)[0]
    if (isA2uiCodeElement(child) && fenceClosed) {
      // The pre unwraps: a surface brings its own card frame, no code-block chrome around it.
      return (
        <Suspense fallback={basePre}>
          <A2uiSurfaceHost
            messageId={messageId}
            source={String(child.props.children ?? '')}
            occurrence={messageLineOf(blockStartLine, node)}
            fenceTheme={fenceThemeOf(codeChildOf(node))}
            fallback={basePre}
          />
        </Suspense>
      )
    }
    return basePre
  }
  function Code({
    className,
    children,
    node
  }: {
    className?: string
    children?: ReactNode
    node?: Element
  }) {
    // The code element is the node itself here, not the pre's first child.
    const blockStartLine = useContext(CommentMarkdownBlockLineContext)
    const isConfirmed = useContext(CommentMarkdownClosingFenceContext)
    const fenceClosed =
      isConfirmed !== null &&
      node?.type === 'element' &&
      node.properties[MARKDOWN_CLOSING_FENCE] === 'true' &&
      isConfirmed(node.position)
    if (codeLanguage(className) === NATIVE_CHAT_A2UI_FENCE_LANG && fenceClosed) {
      const codeBlock = (
        <CommentMarkdownDocumentCode className={className}>{children}</CommentMarkdownDocumentCode>
      )
      return (
        <Suspense fallback={codeBlock}>
          <A2uiSurfaceHost
            messageId={messageId}
            source={String(children ?? '')}
            occurrence={messageLineOf(blockStartLine, node)}
            fenceTheme={fenceThemeOf(node)}
            fallback={codeBlock}
          />
        </Suspense>
      )
    }
    return (
      <CommentMarkdownDocumentCode className={className}>{children}</CommentMarkdownDocumentCode>
    )
  }
  return {
    remarkPlugins: [],
    sanitizeAttributes: {},
    components: { pre: Pre, code: Code }
  }
}

/** Keep the message's extension stable so streaming re-parses do not remount a mounted surface. */
export function useNativeChatA2uiMarkdownExtension(
  messageId: string | undefined,
  renderCodeBlock: DocumentCodeBlockRenderer | undefined,
  enabled: boolean
): CommentMarkdownExtension | undefined {
  return useMemo(
    () =>
      enabled && messageId !== undefined
        ? createA2uiExtension(messageId, renderCodeBlock)
        : undefined,
    [enabled, messageId, renderCodeBlock]
  )
}
