import { isWrapBreak } from './html-emphasis-delimiter'
import { textContent } from './html-inline-elements'
import { WORKSPACE_IMAGE_PATH_ATTRIBUTE } from './markdown-inline-render'
import { recordBacktickRuns } from './markdown-code-span-boundaries'

const EMPTY_RUNS: ReadonlySet<number> = new Set()
const INLINE_FLUSH_RE = /^(?:em|i|strong|b|s|del|strike|a|img|br|ul|ol|pre)$/
const ITEM_FLUSH_RE = /^(?:em|i|strong|b|s|del|strike|a|img|br|p|div|ul|ol|pre)$/
const codeText = (node: Node) => textContent(node).replace(/\r\n?|\n/g, ' ')

function attrValues(el: Element, tag: string): (string | null)[] {
  const src = el.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? el.getAttribute('src')
  return tag === 'img'
    ? [el.getAttribute('alt'), src, el.getAttribute('title')]
    : [el.getAttribute('href'), el.getAttribute('title')]
}

function pushChildren(target: (Node | null)[], node: Node): void {
  for (let i = 0; i < node.childNodes.length; i++) {
    target.push(node.childNodes[i]!)
  }
}

const MARK_TAG_RE = /^(?:em|i|strong|b|s|del|strike)$/

export function hasMarkContent(root: Element, itemMode: boolean): boolean {
  const stack: [Node, boolean][] = []
  for (let i = root.childNodes.length - 1; i >= 0; i--) {
    stack.push([root.childNodes[i]!, false])
  }
  while (stack.length > 0) {
    const [node, inBlock] = stack.pop()!
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent && (!inBlock || /\S/.test(node.textContent))) {
        return true
      }
    } else if (node instanceof Element) {
      const tag = node.tagName.toLowerCase()
      if (tag === 'img' || tag === 'a' || (tag === 'br' && (!inBlock || !isWrapBreak(node)))) {
        return true
      }
      if (tag === 'code' && node.parentElement && !/^pre$/i.test(node.parentElement.tagName)) {
        if (codeText(node) !== '') {
          return true
        }
      } else if (tag !== 'label') {
        const nextBlock = inBlock || (itemMode && (tag === 'p' || tag === 'div'))
        for (let i = node.childNodes.length - 1; i >= 0; i--) {
          stack.push([node.childNodes[i]!, nextBlock])
        }
      }
    }
  }
  return false
}

function collectNonEmpty(
  nodes: Iterable<Node>,
  hasInherited: boolean,
  itemMode: boolean
): [Set<Node>, Set<Node>] | null {
  const order: Node[] = Array.from(nodes)
  let hasBacktickOrCode = hasInherited
  for (let i = 0; i < order.length; i++) {
    const node = order[i]!
    if (node.nodeType === Node.TEXT_NODE) {
      hasBacktickOrCode ||= Boolean(node.textContent?.includes('`'))
    } else if (node instanceof Element) {
      const tag = node.tagName.toLowerCase()
      if (tag === 'code') {
        hasBacktickOrCode = true
      } else if (tag === 'img' || tag === 'a') {
        hasBacktickOrCode ||= attrValues(node, tag).some((a) => a?.includes('`'))
        if (tag === 'a') {
          pushChildren(order, node)
        }
      } else if (tag !== 'ul' && tag !== 'ol' && tag !== 'pre' && tag !== 'label') {
        pushChildren(order, node)
      }
    }
  }
  if (!hasBacktickOrCode) {
    return null
  }
  // BFS `order` visited backwards is strictly bottom-up, marking non-empty blocks and marks in O(nodes).
  const nonEmptyBlocks = new Set<Node>()
  const nonEmptyMarks = new Set<Node>()
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i]!
    const el = node instanceof Element ? node : null
    const tag = el ? el.tagName.toLowerCase() : ''
    const isBlockMedia =
      tag === 'img' ||
      tag === 'a' ||
      (tag === 'br' && !(itemMode && el !== null && isWrapBreak(el))) ||
      (tag === 'code' && codeText(node) !== '')
    const hasText = node.nodeType === Node.TEXT_NODE && Boolean(node.textContent)
    if (nonEmptyBlocks.has(node) || isBlockMedia || (hasText && /\S/.test(node.textContent!))) {
      nonEmptyBlocks.add(node)
      if (node.parentNode) {
        nonEmptyBlocks.add(node.parentNode)
      }
    }
    const isEmptyBlock = itemMode && (tag === 'p' || tag === 'div') && !nonEmptyBlocks.has(node)
    if (!isEmptyBlock && (nonEmptyMarks.has(node) || isBlockMedia || tag === 'br' || hasText)) {
      nonEmptyMarks.add(node)
      if (node.parentNode) {
        nonEmptyMarks.add(node.parentNode)
      }
    }
  }
  return [nonEmptyBlocks, nonEmptyMarks]
}

/**
 * Lazily runs one iterative O(nodes) right-to-left DFS over `nodes` on the first query, recording
 * the exact backtick run lengths that follow each `<a>` (and item `<p>`/`<div>`) while merging
 * consecutive `<code>` spans and text across transparent wrappers the same way `runInline` does.
 */
export function createFollowingBacktickRuns(
  inherited: ReadonlySet<number> | null,
  nodes: Iterable<Node>,
  itemMode: boolean
): (node: Node) => ReadonlySet<number> | null {
  let runsByNode: Map<Node, ReadonlySet<number>> | null = null
  const build = (): Map<Node, ReadonlySet<number>> => {
    const map = new Map<Node, ReadonlySet<number>>()
    const sets = collectNonEmpty(nodes, inherited !== null && inherited.size > 0, itemMode)
    if (!sets) {
      return map
    }
    const [nonEmptyBlocks, nonEmptyMarks] = sets
    const running = new Set<number>(inherited ?? undefined)
    let snapshot: ReadonlySet<number> = running.size > 0 ? new Set(running) : EMPTY_RUNS
    let prevSize = running.size
    const codeChunks: string[] = []
    const textChunks: string[] = []
    const flushRe = itemMode ? ITEM_FLUSH_RE : INLINE_FLUSH_RE
    const sync = () => {
      if (running.size !== prevSize) {
        snapshot = new Set(running)
        prevSize = running.size
      }
    }
    const flushChunks = (chunks: string[], isCode: boolean) => {
      if (chunks.length > 0) {
        let merged = ''
        for (let i = chunks.length - 1; i >= 0; i--) {
          merged += chunks[i]!
        }
        if (isCode || merged.includes('`')) {
          recordBacktickRuns(merged, running, isCode)
          sync()
        }
        chunks.length = 0
      }
    }
    // `null` sentinels mark exit from a flushing element so inner `<code>` or text cannot merge outward.
    const stack: (Node | null)[] = Array.from(nodes)
    while (stack.length > 0) {
      const node = stack.pop()
      if (!node) {
        flushChunks(codeChunks, true)
        flushChunks(textChunks, false)
      } else if (node.nodeType === Node.TEXT_NODE) {
        if (node.textContent) {
          flushChunks(codeChunks, true)
          textChunks.push(node.textContent)
        }
      } else if (node instanceof Element) {
        const tag = node.tagName.toLowerCase()
        if (tag === 'code') {
          const raw = codeText(node)
          if (raw) {
            flushChunks(textChunks, false)
            // Each link inside code now has its own fence, independent of longer runs outside it.
            if (node.childElementCount) {
              for (const link of node.querySelectorAll('a')) {
                recordBacktickRuns(codeText(link), running, true)
              }
            }
            codeChunks.push(raw)
          }
        } else if (
          tag !== 'label' &&
          !(MARK_TAG_RE.test(tag) && !nonEmptyMarks.has(node)) &&
          (!itemMode || (tag !== 'p' && tag !== 'div') || nonEmptyBlocks.has(node))
        ) {
          const flushes = flushRe.test(tag)
          if (flushes) {
            flushChunks(codeChunks, true)
            flushChunks(textChunks, false)
          }
          if (tag !== 'ul' && tag !== 'ol' && tag !== 'pre') {
            if (tag === 'a' || (itemMode && (tag === 'p' || tag === 'div'))) {
              map.set(node, snapshot)
            }
            if (tag === 'img' || tag === 'a') {
              for (const attr of attrValues(node, tag)) {
                if (attr?.includes('`')) {
                  recordBacktickRuns(attr, running)
                }
              }
              sync()
            }
            if (tag !== 'img') {
              if (flushes) {
                stack.push(null)
              }
              pushChildren(stack, node)
            }
          }
        }
      }
    }
    flushChunks(codeChunks, true)
    flushChunks(textChunks, false)
    return map
  }
  return (node: Node) => {
    runsByNode ??= build()
    const runs = runsByNode.get(node)
    return runs && runs.size > 0 ? runs : null
  }
}
