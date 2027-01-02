import type { Root } from 'mdast'
import React from 'react'
import remend from 'remend'
import Markdown from 'react-markdown'
import { maskCodexFileCitations } from '#shared/native-chat/file-access/codex-file-citation'
import type { CommentMarkdownExtension } from './CommentMarkdown'
import { useChatMathRendering } from './chat-markdown-math-rendering'
import { rehypeWordFade } from './comment-markdown-word-fade'
import {
  CommentMarkdownClosingFenceContext,
  createClosingFenceCheck
} from './comment-markdown-code-fence'
import {
  sharedRehypePlugin,
  sharedRemarkPlugin,
  sharedRemarkProcessor
} from './comment-markdown-processors'
import {
  repairStreamingBlock,
  splitMarkdownTopLevelBlocks,
  type HtmlRendersAsText,
  type MarkdownBlock,
  type MarkdownBlockSplit
} from './markdown-top-level-blocks'

type RemarkPlugins = NonNullable<React.ComponentProps<typeof Markdown>['remarkPlugins']>
type RehypePlugins = NonNullable<React.ComponentProps<typeof Markdown>['rehypePlugins']>

type MemoizedMarkdownProps = React.ComponentProps<typeof Markdown> & {
  math: boolean
  /** Source offset in this block where fading words start; none renders plain. */
  fadeFrom?: number
  /** The block no longer grows: while it fades it keeps the fade point it first rendered with, so
   *  steps don't re-run its pipeline. Its words finish fading on their own. */
  fadeSettled?: boolean
  /** Block offsets of selected fading words, whose groups keep their word elements. */
  fadeHoldFrom?: number
  fadeHoldTo?: number
  /** Where this block starts in the whole content. */
  fadeBase?: number
  block?: MarkdownBlock
  blockRemarkPlugin?: RemarkPlugins[number]
  authoredCodeFenceSource?: string
}

/** Equal props, except that a settled block's moving fade point doesn't count until it renders plain. */
// Runs for every block of a reply on every step, so it compares in place and allocates nothing.
function sameBlockRender(previous: MemoizedMarkdownProps, next: MemoizedMarkdownProps): boolean {
  const before = previous.fadeFrom
  const after = next.fadeFrom
  const holdsFade = next.fadeSettled === true && before !== undefined && after !== undefined
  if (before !== after && !holdsFade) {
    return false
  }
  const was: Readonly<Record<string, unknown>> = previous
  const is: Readonly<Record<string, unknown>> = next
  let count = 0
  for (const key in was) {
    if (key === 'fadeFrom' || !Object.hasOwn(was, key)) {
      continue
    }
    count += 1
    if (!Object.hasOwn(is, key) || !Object.is(was[key], is[key])) {
      return false
    }
  }
  for (const key in is) {
    if (key !== 'fadeFrom' && Object.hasOwn(is, key)) {
      count -= 1
    }
  }
  return count === 0
}

/** One render of the pipeline; memoized so an unchanged block is not parsed again. */
export const MemoizedMarkdown = React.memo(function DeferredMarkdown({
  math,
  fadeFrom,
  fadeSettled: _settled,
  fadeHoldFrom,
  fadeHoldTo,
  fadeBase = 0,
  block,
  blockRemarkPlugin,
  authoredCodeFenceSource,
  ...props
}: MemoizedMarkdownProps) {
  const renderMath = useChatMathRendering(math)
  // Only text that arrives in steps renders often enough to keep a processor for its plugins.
  const repeats = block !== undefined || fadeFrom !== undefined
  const plugins = React.useMemo<RehypePlugins>(
    () => [
      ...(props.rehypePlugins && repeats
        ? [sharedRehypePlugin(props.rehypePlugins)]
        : (props.rehypePlugins ?? [])),
      ...(math ? [renderMath] : []),
      ...(fadeFrom === undefined
        ? []
        : [
            [
              rehypeWordFade,
              {
                from: fadeFrom,
                base: fadeBase,
                ...(fadeHoldFrom !== undefined && fadeHoldTo !== undefined
                  ? { hold: { from: fadeHoldFrom, to: fadeHoldTo } }
                  : {})
              }
            ] satisfies RehypePlugins[number]
          ])
    ],
    [props.rehypePlugins, repeats, math, renderMath, fadeFrom, fadeHoldFrom, fadeHoldTo, fadeBase]
  )
  const parsedPlugins = React.useMemo<RemarkPlugins>(() => {
    if (!props.remarkPlugins || !repeats) {
      const remarkPlugins = props.remarkPlugins ?? []
      return blockRemarkPlugin ? [blockRemarkPlugin, ...remarkPlugins] : remarkPlugins
    }
    const parsed = block?.tree && { source: markdownBlockContent(block), tree: block.tree }
    const shared = sharedRemarkPlugin(props.remarkPlugins, parsed)
    return blockRemarkPlugin ? [blockRemarkPlugin, shared] : [shared]
  }, [block, blockRemarkPlugin, repeats, props.remarkPlugins])
  const drawn = props.children ?? ''
  const checkClosingFence = React.useMemo(
    () =>
      authoredCodeFenceSource === undefined
        ? null
        : createClosingFenceCheck(authoredCodeFenceSource, drawn),
    [authoredCodeFenceSource, drawn]
  )
  const markdown = <Markdown {...props} remarkPlugins={parsedPlugins} rehypePlugins={plugins} />
  return checkClosingFence === null ? (
    markdown
  ) : (
    <CommentMarkdownClosingFenceContext.Provider value={checkClosingFence}>
      {markdown}
    </CommentMarkdownClosingFenceContext.Provider>
  )
}, sameBlockRender)

/** The content as the blocks to render. Cut into blocks from the first time it is growing, and
 *  from then on, so the stream ending does not redraw what is already there. */
export function useMarkdownBlocks(
  content: string,
  growing: boolean,
  math: boolean,
  plugins: RemarkPlugins,
  extension?: CommentMarkdownExtension,
  rendersAsText?: HtmlRendersAsText
) {
  const parser = sharedRemarkProcessor(plugins)
  const blocks = useBlockSplit(content, growing, math, parser, extension, rendersAsText)
  const last = blocks.at(-1)
  // Keep the authored block for the next split and for fade and fence offsets.
  const repaired = React.useMemo(() => {
    if (!growing || !last || last.literalMath) {
      return
    }
    const masked = math ? maskCodexFileCitations(last.text) : null
    const closed = remend(masked?.text ?? last.text, {
      linkMode: 'text-only',
      ...(math ? { katex: false, inlineKatex: false } : {})
    })
    const text = masked?.restore(closed) ?? closed
    if (text === last.text) {
      return
    }
    const tree = repairStreamingBlock(last, content, text, (part) => parser.parse(part))
    return { ...last, text, tree }
  }, [last, content, growing, math, parser])
  return { blocks, repaired }
}

function useBlockSplit(
  content: string,
  growing: boolean,
  math: boolean,
  parser: { parse(source: string): Root },
  extension?: CommentMarkdownExtension,
  rendersAsText?: HtmlRendersAsText
): readonly MarkdownBlock[] {
  const [state, setState] = React.useState<{
    parser: typeof parser
    rendersAsText?: HtmlRendersAsText
    split: MarkdownBlockSplit
  } | null>(null)
  // Cuts made while some HTML rendered as text do not hold once it is raw.
  const kept = state?.rendersAsText === rendersAsText ? state : null
  if (kept && kept.parser !== parser) {
    const split = {
      ...kept.split,
      blocks: kept.split.blocks.map(({ tree: _tree, closedFence: _closedFence, ...block }) => block)
    }
    setState({ parser, rendersAsText, split })
    return split.blocks
  }
  const previous = kept?.split ?? null
  if (!growing && kept === null) {
    return [{ start: 0, line: 1, text: content }]
  }
  if (previous?.source === content) {
    return previous.blocks
  }
  const markers = extension?.extraFlowSyntaxMarkers
  const knownGrammar = !extension?.remarkPlugins.length || markers !== undefined
  const next = splitMarkdownTopLevelBlocks(
    content,
    previous,
    math,
    knownGrammar ? (source) => parser.parse(source) : undefined,
    (tail) => !markers?.some((marker) => tail.includes(marker)),
    rendersAsText
  )
  setState({ parser, rendersAsText, split: next })
  return next.blocks
}

export function markdownBlockContent(block: MarkdownBlock): string {
  return block.literalMath && block.end !== undefined
    ? block.text.slice(0, block.end - block.start)
    : block.text
}
