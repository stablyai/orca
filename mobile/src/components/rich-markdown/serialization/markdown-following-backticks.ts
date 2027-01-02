import { isBareUrl, isWrapBreak } from './html-emphasis-delimiter'
import { textContent, type InlineLineBreaks } from './html-inline-elements'
import {
  RAW_LINK_TARGET_ATTRIBUTE,
  RAW_LINK_TITLE_ATTRIBUTE,
  WORKSPACE_IMAGE_PATH_ATTRIBUTE
} from './markdown-inline-render'
import {
  backtickRuns,
  recordBacktickRuns,
  type BacktickRuns
} from './markdown-code-span-boundaries'

const FLUSH_RE = {
  newline: /^(?:em|i|strong|b|s|del|strike|a|img|br|ul|ol|pre)$/,
  item: /^(?:em|i|strong|b|s|del|strike|a|img|br|p|div|ul|ol|pre)$/,
  cell: /^(?:em|i|strong|b|s|del|strike|a|img|br|li|th|td)$/
}

function visitContents(tag: string, breaks: InlineLineBreaks): boolean {
  return breaks === 'cell' || (tag !== 'ul' && tag !== 'ol' && tag !== 'pre')
}

const codeText = (node: Node) => textContent(node).replace(/\r\n?|\n/g, ' ')

function attrValues(el: Element, tag: string): (string | null)[] {
  return [
    tag === 'img' ? el.getAttribute('alt') : null,
    tag === 'img'
      ? (el.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? el.getAttribute('src'))
      : el.getAttribute('href'),
    el.getAttribute(RAW_LINK_TARGET_ATTRIBUTE),
    el.getAttribute('title'),
    el.getAttribute(RAW_LINK_TITLE_ATTRIBUTE)
  ]
}

type Visit = Node | null | 'end-code'

function pushChildren(target: Visit[], node: Node): void {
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
  breaks: InlineLineBreaks
): [Set<Node>, Set<Node>] | null {
  const itemMode = breaks === 'item'
  const order: Node[] = Array.from(nodes)
  let hasBacktickOrCode = hasInherited
  for (let i = 0; i < order.length; i++) {
    const node = order[i]!
    if (node.nodeType === Node.TEXT_NODE) {
      hasBacktickOrCode ||= Boolean(node.textContent?.includes('`'))
    } else if (node instanceof Element) {
      const tag = node.tagName.toLowerCase()
      if (tag === 'code' && node.parentElement?.localName !== 'pre') {
        hasBacktickOrCode = true
      } else if (tag === 'img' || tag === 'a') {
        hasBacktickOrCode ||= attrValues(node, tag).some((a) => a?.includes('`'))
        if (tag === 'a') {
          pushChildren(order, node)
        }
      } else if (tag !== 'label' && visitContents(tag, breaks)) {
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
  inherited: BacktickRuns | null,
  nodes: Iterable<Node>,
  breaks: InlineLineBreaks
): (node: Node) => BacktickRuns | null {
  const itemMode = breaks === 'item'
  let runsByNode: Map<Node, BacktickRuns> | null = null
  const build = (): Map<Node, BacktickRuns> => {
    const map = new Map<Node, BacktickRuns>()
    const sets = collectNonEmpty(nodes, inherited !== null, breaks)
    if (!sets) {
      return map
    }
    const [nonEmptyBlocks, nonEmptyMarks] = sets
    const running = new Set<number>()
    let snapshot = inherited
    let prevSize = 0
    const codeChunks: string[] = []
    const textChunks: string[] = []
    const flushRe = FLUSH_RE[breaks]
    const sync = () => {
      if (running.size !== prevSize) {
        snapshot = backtickRuns(inherited, new Set(running))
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
    const stack: Visit[] = Array.from(nodes)
    let inCode = false
    while (stack.length > 0) {
      const node = stack.pop()
      if (node === 'end-code') {
        inCode = false
      } else if (inCode && node && (node.nodeType === Node.TEXT_NODE || node.nodeName === 'BR')) {
        const raw = codeText(node)
        if (raw) {
          flushChunks(textChunks, false)
          codeChunks.push(raw)
        }
      } else if (!node) {
        flushChunks(codeChunks, true)
        flushChunks(textChunks, false)
      } else if (node.nodeType === Node.TEXT_NODE) {
        if (node.textContent) {
          flushChunks(codeChunks, true)
          textChunks.push(node.textContent)
        }
      } else if (node instanceof Element) {
        const tag = node.tagName.toLowerCase()
        // Match runInline: a link or image splits code, but wrappers and adjacent code merge.
        if (inCode && tag !== 'img' && (tag !== 'a' || isBareUrl(node))) {
          pushChildren(stack, node)
        } else if (tag === 'code' && node.parentElement?.localName !== 'pre') {
          inCode = true
          stack.push('end-code')
          pushChildren(stack, node)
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
          if (visitContents(tag, breaks)) {
            if ((tag === 'a' || (itemMode && (tag === 'p' || tag === 'div'))) && snapshot) {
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
    return runsByNode.get(node) ?? null
  }
}
