import { Children, isValidElement, lazy, Suspense, useMemo, type ReactNode } from 'react'
import type { Element } from 'hast'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  CommentMarkdownDocumentCode,
  CommentMarkdownDocumentPre
} from '@/components/comment-markdown/comment-markdown-code-renderers'
import type { DocumentCodeBlockRenderer } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { NATIVE_CHAT_A2UI_FENCE_LANG } from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-fence'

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

function createA2uiExtension(
  messageId: string,
  renderCodeBlock: DocumentCodeBlockRenderer | undefined
): CommentMarkdownExtension {
  function Pre({ node, children }: { node?: Element; children?: ReactNode }): React.JSX.Element {
    const basePre = (
      <CommentMarkdownDocumentPre renderCodeBlock={renderCodeBlock} node={node}>
        {children}
      </CommentMarkdownDocumentPre>
    )
    const child = Children.toArray(children)[0]
    if (isA2uiCodeElement(child)) {
      // The pre unwraps: a surface brings its own card frame, no code-block chrome around it.
      return (
        <Suspense fallback={basePre}>
          <A2uiSurfaceHost
            messageId={messageId}
            source={String(child.props.children ?? '')}
            fallback={basePre}
          />
        </Suspense>
      )
    }
    return basePre
  }
  function Code({ className, children }: { className?: string; children?: ReactNode }) {
    if (codeLanguage(className) === NATIVE_CHAT_A2UI_FENCE_LANG) {
      const codeBlock = (
        <CommentMarkdownDocumentCode className={className}>{children}</CommentMarkdownDocumentCode>
      )
      return (
        <Suspense fallback={codeBlock}>
          <A2uiSurfaceHost
            messageId={messageId}
            source={String(children ?? '')}
            fallback={codeBlock}
          />
        </Suspense>
      )
    }
    return (
      <CommentMarkdownDocumentCode className={className}>{children}</CommentMarkdownDocumentCode>
    )
  }
  return { remarkPlugins: [], sanitizeAttributes: {}, components: { pre: Pre, code: Code } }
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
