import type { Root, RootContent } from 'mdast'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import { hasDetailsSectionTag } from '../blocks/mobile-markdown-details'
import type { MathEnv } from '../math/mobile-markdown-math'
import { markdownTokens, parseMobileMarkdownTree } from './mobile-markdown-tree'

const rootSettledCounts = new WeakMap<Root, number>()

/** How many leading blocks of `root` came unchanged from an append-only growing parse. */
export function mobileMarkdownSettledCount(root: Root): number {
  return rootSettledCounts.get(root) ?? 0
}

/** One parse's finished blocks, kept for the next parse of the same text grown longer. */
export type MobileMarkdownTreeCache = {
  source: string
  chatMath: boolean
  documentImages: boolean
  link: (root: Root) => void
  /** Linked nodes of the blocks before `line`; text added later cannot change them. */
  settled: RootContent[]
  /** The first unfinished line, and where it starts in `source`. */
  line: number
  offset: number
}

const NOTHING_SETTLED = { settled: [], line: 0, offset: 0 }

/** Kinds of top-level block a later line can still join after a blank line. */
const CONTINUES_AFTER_BLANK = new Set(['bullet_list_open', 'ordered_list_open', 'code_block'])

/** The token index where the last finished block ends (0: none yet): before a top-level block that has a blank line above it,
 *  under a block no later line can join, and above the block holding a waiting math opener. Text added later starts no earlier. */
function finishedSplit(tokens: readonly Token[], waitingMathLine = Infinity): number {
  let split = 0
  let above: Token | undefined
  for (const [index, token] of tokens.entries()) {
    if (token.level !== 0 || token.nesting === -1 || !token.map) {
      continue
    }
    if (above?.map && above.map[1] < token.map[0] && !CONTINUES_AFTER_BLANK.has(above.type)) {
      split = index
    }
    if (token.map[1] > waitingMathLine) {
      return split
    }
    above = token
  }
  return split
}

// Shift mdast node line positions instead of prepending '\n'.repeat(line) and making markdown-it rescan hundreds of blank lines every token.
function shiftNodePositions(node: Root | RootContent, lineOffset: number): void {
  if (lineOffset <= 0) {
    return
  }
  if (node.position) {
    node.position.start.line += lineOffset
    node.position.end.line += lineOffset
  }
  if ('children' in node && Array.isArray(node.children)) {
    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index]
      if (child) {
        shiftNodePositions(child, lineOffset)
      }
    }
  }
}

/** `parseMobileMarkdownTree` for text that grows by appending, then `link`ed: blocks finished in
 *  an earlier parse keep their nodes, and only the text after them is parsed again. */
export function parseGrowingMobileMarkdownTree(
  previous: MobileMarkdownTreeCache | null,
  source: string,
  growing: boolean,
  chatMath: boolean,
  link: (root: Root) => void,
  documentImages = false
): { root: Root; cache: MobileMarkdownTreeCache | null } {
  const whole = (parsed?: { env: MathEnv; tokens: readonly Token[] }) => {
    const root = parseMobileMarkdownTree(source, growing, chatMath, parsed, documentImages)
    link(root)
    return { root, cache: null }
  }
  // A lone \r ends a line for markdown-it but not for the line counting here; `<details>` sections span blocks.
  if (source.includes('\r') || hasDetailsSectionTag(source)) {
    return whole()
  }
  const resume =
    previous?.chatMath === chatMath &&
    previous.documentImages === documentImages &&
    previous.link === link &&
    source.startsWith(previous.source)
  let { settled, line, offset } = resume ? previous : NOTHING_SETTLED
  const growingResult = (tail: Root) => {
    const root: Root = { type: 'root', children: [...settled, ...tail.children] }
    rootSettledCounts.set(root, settled.length)
    return {
      root,
      cache: { source, chatMath, documentImages, link, settled, line, offset }
    }
  }
  const env: MathEnv & { references?: unknown; footnotes?: unknown } = { chatMath }
  const unfinished = offset === 0 ? source : source.slice(offset)
  let tokens = markdownTokens(unfinished, env)
  // Link reference definitions and footnotes reach across blocks; the next parse starts whole.
  if (env.references || env.footnotes) {
    return whole(line === 0 ? { env, tokens } : undefined)
  }
  const split = finishedSplit(tokens, env.waitingMathLine)
  if (split > 0) {
    const finished = parseMobileMarkdownTree(
      unfinished,
      false,
      chatMath,
      { env, tokens: tokens.slice(0, split) },
      documentImages
    )
    shiftNodePositions(finished, line)
    link(finished)
    settled = [...settled, ...finished.children]
    const advanceLines = tokens[split]!.map![0]
    for (let step = 0; step < advanceLines; step += 1) {
      offset = source.indexOf('\n', offset) + 1
    }
    line += advanceLines
    // Re-slice tokens relative to the new unfinished tail; shift their maps back by advanceLines.
    const nextUnfinished = source.slice(offset)
    const nextEnv: MathEnv & { references?: unknown; footnotes?: unknown } = { chatMath }
    const tail = parseMobileMarkdownTree(
      nextUnfinished,
      growing,
      chatMath,
      { env: nextEnv, tokens: markdownTokens(nextUnfinished, nextEnv) },
      documentImages
    )
    if (nextEnv.references || nextEnv.footnotes) {
      return whole()
    }
    shiftNodePositions(tail, line)
    link(tail)
    return growingResult(tail)
  }
  const tail = parseMobileMarkdownTree(
    unfinished,
    growing,
    chatMath,
    { env, tokens },
    documentImages
  )
  if (env.references || env.footnotes) {
    return whole()
  }
  shiftNodePositions(tail, line)
  link(tail)
  return growingResult(tail)
}
