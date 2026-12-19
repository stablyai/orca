import { WORKSPACE_IMAGE_PATH_ATTRIBUTE } from './markdown-inline-render'
import { recordBacktickRuns } from './markdown-code-span-boundaries'

const EMPTY_RUNS: ReadonlySet<number> = new Set()
const INLINE_FLUSH_RE = /^(?:em|i|strong|b|s|del|strike|a|img|br|ul|ol|pre)$/
const ITEM_FLUSH_RE = /^(?:em|i|strong|b|s|del|strike|a|img|br|p|div|ul|ol|pre)$/

function codeText(node: Node): string {
  if (node.nodeType === Node.COMMENT_NODE) {
    return ''
  }
  if (node instanceof Element) {
    if (node.tagName.toLowerCase() === 'br') {
      return ' '
    }
    let out = ''
    for (let c = node.firstChild; c; c = c.nextSibling) {
      out += codeText(c)
    }
    return out
  }
  return (node.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\r\n?|\n/g, ' ')
}

function attrValues(el: Element, tag: string): (string | null)[] {
  return tag === 'img'
    ? [
        el.getAttribute('alt'),
        el.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? el.getAttribute('src'),
        el.getAttribute('title')
      ]
    : [el.getAttribute('href'), el.getAttribute('title')]
}

function pushChildren(target: (Node | null)[], node: Node): void {
  for (let i = 0; i < node.childNodes.length; i++) {
    target.push(node.childNodes[i]!)
  }
}

function collectItemBlocks(nodes: Iterable<Node>, hasInherited: boolean): Set<Node> | null {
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
  // BFS `order` visited backwards is strictly bottom-up, marking every non-empty ancestor in O(nodes).
  const nonEmpty = new Set<Node>()
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i]!
    const filled =
      nonEmpty.has(node) ||
      (node.nodeType === Node.TEXT_NODE
        ? Boolean(node.textContent && /\S/.test(node.textContent))
        : node instanceof Element &&
          (/^(?:img|a|br)$/.test(node.tagName.toLowerCase()) ||
            (node.tagName.toLowerCase() === 'code' && codeText(node) !== '')))
    if (filled) {
      nonEmpty.add(node)
      if (node.parentNode) {
        nonEmpty.add(node.parentNode)
      }
    }
  }
  return nonEmpty
}

/**
 * Lazily runs one iterative O(nodes) right-to-left DFS over `nodes` on the first query, recording
 * the exact backtick run lengths that follow each `<a>` (and item `<p>`/`<div>`) while merging
 * consecutive `<code>` spans across transparent wrappers the same way `runInline` does.
 */
export function createFollowingBacktickRuns(
  inherited: ReadonlySet<number> | null,
  nodes: Iterable<Node>,
  itemMode: boolean
): (node: Node) => ReadonlySet<number> | null {
  let runsByNode: Map<Node, ReadonlySet<number>> | null = null
  const build = (): Map<Node, ReadonlySet<number>> => {
    const map = new Map<Node, ReadonlySet<number>>()
    const nonEmptyBlocks = itemMode
      ? collectItemBlocks(nodes, inherited !== null && inherited.size > 0)
      : null
    if (itemMode && !nonEmptyBlocks) {
      return map
    }
    const running = new Set<number>(inherited ?? undefined)
    let snapshot: ReadonlySet<number> = running.size > 0 ? new Set(running) : EMPTY_RUNS
    let prevSize = running.size
    const codeChunks: string[] = []
    const flushRe = itemMode ? ITEM_FLUSH_RE : INLINE_FLUSH_RE
    const sync = () => {
      if (running.size !== prevSize) {
        snapshot = new Set(running)
        prevSize = running.size
      }
    }
    const flushCode = () => {
      if (codeChunks.length > 0) {
        let merged = ''
        for (let i = codeChunks.length - 1; i >= 0; i--) {
          merged += codeChunks[i]!
        }
        recordBacktickRuns(merged, running, true)
        codeChunks.length = 0
        sync()
      }
    }
    // `null` sentinels mark exit from a flushing element so inner `<code>` cannot merge outward.
    const stack: (Node | null)[] = Array.from(nodes)
    while (stack.length > 0) {
      const node = stack.pop()
      if (!node) {
        flushCode()
      } else if (node.nodeType === Node.TEXT_NODE) {
        if (node.textContent) {
          flushCode()
          if (node.textContent.includes('`')) {
            recordBacktickRuns(node.textContent, running)
            sync()
          }
        }
      } else if (node instanceof Element) {
        const tag = node.tagName.toLowerCase()
        if (tag === 'code') {
          const raw = codeText(node)
          if (raw) {
            codeChunks.push(raw)
          }
        } else if (
          tag !== 'label' &&
          (!itemMode || (tag !== 'p' && tag !== 'div') || nonEmptyBlocks!.has(node))
        ) {
          const flushes = flushRe.test(tag)
          if (flushes) {
            flushCode()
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
    flushCode()
    return map
  }
  return (node: Node) => {
    runsByNode ??= build()
    const runs = runsByNode.get(node)
    return runs && runs.size > 0 ? runs : null
  }
}
