import type { ReactNode } from 'react'
import type { Element } from 'hast'
import type { Root } from 'mdast'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { documentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { markdownNodeDirection } from '@/components/comment-markdown/markdown-text-direction'
import {
  matchNativeChatCitations,
  type NativeChatCitation,
  type NativeChatCitationMatch
} from '../../../../../shared/native-chat/input/quotes/native-chat-citation'
import { requestNativeChatCitationJump } from '../viewport/navigation/native-chat-citation-target'

type CitedQuotes = {
  matches: readonly NativeChatCitationMatch[]
  byGroup: ReadonlyMap<string, NativeChatCitation>
}

/** Marks the blockquote each citation was quoted into. The text decides, by where each quote's `>`
 *  sits, so a quote edited since it was sent stays plain Markdown. */
function remarkNativeChatCitations(matches: readonly NativeChatCitationMatch[]) {
  const byMarker = new Map(matches.map((match) => [match.start, match.citation.groupId]))
  const byLine = new Map(matches.map((match) => [match.lineStart, match.citation.groupId]))
  return (tree: Root): void => {
    for (const node of tree.children) {
      if (node.type !== 'blockquote') {
        continue
      }
      const offset = node.position?.start.offset
      const groupId =
        offset === undefined ? undefined : (byMarker.get(offset) ?? byLine.get(offset))
      if (groupId !== undefined) {
        node.data = {
          ...node.data,
          hProperties: { ...node.data?.hProperties, dataNativeChatCitation: groupId }
        }
      }
    }
  }
}

/** A quote that remembers where it came from: the same gray quote, with nothing that reads as a
 *  link, opening its passage on click, Enter or Space. */
function NativeChatCitationQuote({
  citation,
  node,
  children
}: {
  citation: NativeChatCitation
  node?: Element | undefined
  children?: ReactNode
}): React.JSX.Element {
  const jump = (fromKeyboard: boolean): void => {
    // Selecting words inside the quote copies them; only a plain press opens the source.
    if (!fromKeyboard && window.getSelection()?.isCollapsed === false) {
      return
    }
    requestNativeChatCitationJump(citation, fromKeyboard)
  }
  // A link inside the quote keeps its own press.
  const own = (target: EventTarget | null): boolean =>
    !(target instanceof Element && target.closest('a, button'))
  return (
    <blockquote
      dir={markdownNodeDirection(node)}
      data-native-chat-citation={citation.groupId}
      role="button"
      tabIndex={0}
      className="my-3 cursor-pointer rounded-e-sm border-s-2 border-border/70 ps-3 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={(event) => {
        // A press that follows a double click ends its selection, which the check above then spares.
        if (event.detail < 2 && own(event.target)) {
          jump(event.detail === 0)
        }
      }}
      onKeyDown={(event) => {
        if ((event.key === 'Enter' || event.key === ' ') && own(event.target)) {
          event.preventDefault()
          jump(true)
        }
      }}
    >
      {children}
    </blockquote>
  )
}

/** The citations `content` still carries as quote blocks, each by its group. */
export function nativeChatCitationsIn(
  content: string,
  citations: readonly NativeChatCitation[] | undefined
): CitedQuotes {
  const matches = citations ? matchNativeChatCitations(content, citations) : []
  return {
    matches,
    byGroup: new Map(matches.map((match) => [match.citation.groupId, match.citation]))
  }
}

/** Makes each quote the text still carries open the passage it was taken from; every other quote
 *  keeps the document's own. */
export function withNativeChatCitations(
  extension: CommentMarkdownExtension,
  cited: CitedQuotes
): CommentMarkdownExtension {
  if (cited.matches.length === 0) {
    return extension
  }
  const Quote = documentCommentMarkdownComponents.blockquote
  return {
    ...extension,
    remarkPlugins: [...extension.remarkPlugins, [remarkNativeChatCitations, cited.matches]],
    sanitizeAttributes: { ...extension.sanitizeAttributes, blockquote: ['dataNativeChatCitation'] },
    components: {
      ...extension.components,
      blockquote: (props) => {
        const groupId = props.node?.properties.dataNativeChatCitation
        const citation = typeof groupId === 'string' ? cited.byGroup.get(groupId) : undefined
        return citation ? (
          <NativeChatCitationQuote citation={citation} node={props.node}>
            {props.children}
          </NativeChatCitationQuote>
        ) : typeof Quote === 'function' ? (
          <Quote {...props} />
        ) : null
      }
    }
  }
}
