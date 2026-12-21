import React, { createContext, useContext } from 'react'
import type { Element, ElementContent, Root } from 'hast'
import type { Components } from 'react-markdown'
import {
  ANY_LETTER_PATTERN,
  DIRECTION_SAMPLE_CHARS,
  firstStrongTextDirection,
  RTL_LETTER_PATTERN,
  type TextDirection
} from '../../../../shared/text/first-strong-text-direction'
import { hasProseLetter } from '@/lib/text/prose-direction'
import { orderedListWideNumberIndent } from './markdown-ordered-list-indent'

const URL_OR_PATH_PATTERN = /^(?:https?:\/\/|file:\/\/|\/|\.\.?\/|[A-Za-z]:\\)/i

const SKIPPED_DIRECTION_TAGS = new Set(['code', 'pre', 'svg', 'style', 'script'])
const BLOCK_SEPARATOR_TAGS = new Set([
  'br',
  'p',
  'li',
  'tr',
  'td',
  'th',
  'div',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol'
])

/** Detect natural paragraph direction from prose words, ignoring URLs/paths when RTL letters appear. */
export function detectMarkdownTextDirection(text: string): TextDirection | undefined {
  if (!RTL_LETTER_PATTERN.test(text)) {
    return ANY_LETTER_PATTERN.test(text) ? 'ltr' : undefined
  }
  let rtlTokens = 0
  let ltrTokens = 0
  let firstStrong: TextDirection | undefined
  for (const token of text.split(/\s+/)) {
    if (!token) {
      continue
    }
    if (!RTL_LETTER_PATTERN.test(token)) {
      if (
        !URL_OR_PATH_PATTERN.test(token) &&
        !token.includes('/') &&
        !token.includes('\\') &&
        ANY_LETTER_PATTERN.test(token)
      ) {
        ltrTokens += 1
        firstStrong ??= 'ltr'
      }
      continue
    }
    const tokenDir = firstStrongTextDirection(token)
    if (tokenDir === 'rtl') {
      rtlTokens += 1
      firstStrong ??= 'rtl'
    } else if (tokenDir === 'ltr') {
      ltrTokens += 1
      firstStrong ??= 'ltr'
    }
  }
  if (rtlTokens > ltrTokens) {
    return 'rtl'
  }
  if (ltrTokens > rtlTokens) {
    return 'ltr'
  }
  return firstStrong
}

/** A file path label keeps its own left-to-right reading and never decides the paragraph's direction. */
function isNativeChatFileLink(node: Element): boolean {
  const href = node.properties.href
  return (
    node.tagName === 'a' && typeof href === 'string' && href.startsWith('#orca-native-chat-file')
  )
}

function isMathElement(node: Element): boolean {
  if (node.properties.dataChatMath !== undefined) {
    return true
  }
  const className = node.properties.className
  if (!Array.isArray(className)) {
    return false
  }
  return className.some(
    (name) =>
      name === 'katex' ||
      name === 'katex-display' ||
      name === 'math-inline' ||
      name === 'math-display'
  )
}

/** Returns the sample budget left; 0 stops the walk. */
function collectProseText(
  node: Element,
  parts: string[],
  skipNestedLists: boolean,
  budget: number,
  skipLinks: boolean
): number {
  for (const child of node.children) {
    if (budget <= 0) {
      return 0
    }
    if (child.type === 'text') {
      if (child.value.length >= budget) {
        parts.push(child.value.slice(0, budget))
        return 0
      }
      if (child.value) {
        parts.push(child.value)
        budget -= child.value.length
      } else {
        budget -= 1
      }
      continue
    }
    budget -= 1
    if (child.type !== 'element') {
      continue
    }
    if (
      SKIPPED_DIRECTION_TAGS.has(child.tagName) ||
      isNativeChatFileLink(child) ||
      (skipLinks && child.tagName === 'a') ||
      (skipNestedLists && (child.tagName === 'ul' || child.tagName === 'ol')) ||
      isMathElement(child)
    ) {
      continue
    }
    if (child.tagName === 'br') {
      parts.push(' ')
      continue
    }
    const before = parts.length
    budget = collectProseText(child, parts, skipNestedLists, budget, skipLinks)
    if (budget === 0) {
      return 0
    }
    if (parts.length > before && BLOCK_SEPARATOR_TAGS.has(child.tagName)) {
      parts.push(' ')
      budget -= 1
    }
  }
  return budget
}

/** Prose blocks take RTL when any Persian/Arabic letter appears; lists keep the majority rule so
 *  item-versus-list isolation stays meaningful. */
export function markdownNodeDirection(
  node?: Element,
  options?: { skipNestedLists?: boolean; majority?: boolean }
): TextDirection | undefined {
  if (!node) {
    return undefined
  }
  const only = node.children.length === 1 ? node.children[0] : undefined
  if (only?.type === 'text') {
    const text = only.value.slice(0, DIRECTION_SAMPLE_CHARS)
    return !options?.majority && hasProseLetter(text, RTL_LETTER_PATTERN)
      ? 'rtl'
      : detectMarkdownTextDirection(text)
  }
  const sample = (skipLinks: boolean): string => {
    const parts: string[] = []
    collectProseText(
      node,
      parts,
      options?.skipNestedLists === true,
      DIRECTION_SAMPLE_CHARS,
      skipLinks
    )
    return parts.join('')
  }
  // Why: a link label inside a sentence follows the sentence; a block made only of links follows the labels.
  const prose = sample(true)
  const text = ANY_LETTER_PATTERN.test(prose) ? prose : sample(false)
  if (!text) {
    return undefined
  }
  if (!options?.majority && hasProseLetter(text, RTL_LETTER_PATTERN)) {
    return 'rtl'
  }
  return detectMarkdownTextDirection(text)
}

const MarkdownListDirectionContext = createContext<TextDirection | undefined>(undefined)

// Structural blocks set their own direction. Media stays in the run: every image renderer emits
// phrasing elements, inline fallbacks must keep reading order, and block-displayed ones lay out
// against the <li> either way.
const BLOCK_TAGS = new Set([
  'p',
  'pre',
  'ul',
  'ol',
  'blockquote',
  'table',
  'hr',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'details',
  'summary',
  'dl',
  'section',
  'figure'
])

/** Stays outside a run: blocks, display math and the task checkbox, plus <br> so each line isolates.
 *  Known limit: a block inside a phrasing element (raw HTML such as `<a><div>`) stays in the run and
 *  takes the item's direction from it. */
function endsInlineRun(child: Element): boolean {
  const className = child.properties.className
  return (
    BLOCK_TAGS.has(child.tagName) ||
    child.tagName === 'input' ||
    child.tagName === 'br' ||
    child.properties.dataMathDisplay !== undefined ||
    (Array.isArray(className) && className.includes('block'))
  )
}

/** Whitespace, including the word groups streaming wraps it in. */
function isBlank(child: ElementContent): boolean {
  if (child.type === 'text') {
    return child.value.trim() === ''
  }
  return child.type === 'element' && child.tagName === 'span' && child.children.every(isBlank)
}

function isCheckbox(node: ElementContent | undefined): boolean {
  return node?.type === 'element' && node.tagName === 'input' && node.properties.type === 'checkbox'
}

function splitCheckboxGap(node: Root | Element): void {
  for (const child of node.children) {
    if (child.type === 'element' && child.tagName !== 'code' && child.tagName !== 'pre') {
      splitCheckboxGap(child)
    }
  }
  if (node.type !== 'element' || node.tagName !== 'li') {
    return
  }
  for (let index = node.children.length - 1; index > 0; index--) {
    const text = node.children[index]
    const gap = text.type === 'text' ? /^\s+/.exec(text.value)?.[0] : undefined
    if (
      text.type !== 'text' ||
      !gap ||
      gap.length === text.value.length ||
      !isCheckbox(node.children[index - 1])
    ) {
      continue
    }
    // Why: a markdown task's gap is synthetic and its text arrives unpositioned; only raw HTML text
    // has a start, and only a space/tab gap keeps its line and column when shifted.
    const { start, end } = text.position ?? {}
    const at =
      start?.offset === undefined || end === undefined || !/^[ \t]+$/.test(gap)
        ? undefined
        : { ...start, column: start.column + gap.length, offset: start.offset + gap.length }
    node.children.splice(
      index,
      1,
      { type: 'text', value: gap, ...(start && at ? { position: { start, end: at } } : {}) },
      {
        type: 'text',
        value: text.value.slice(gap.length),
        ...(at && end ? { position: { start: at, end } } : {})
      }
    )
  }
}

/** Gives the space after a task checkbox its own text node (also before words fade), so it stays in
 *  the list's direction beside the checkbox instead of moving to the far end of an isolated run. */
export function rehypeTaskCheckboxGap(): (tree: Root) => void {
  return (tree) => splitCheckboxGap(tree)
}

/** Groups each run of inline children in a span, isolated in `dir` when the item opposes its list.
 *  Why always a span: a streamed sibling can flip the list's direction, and a span that only gains
 *  or loses `dir` keeps its words mounted, so their fade does not replay and a selection holds.
 *  Known limit: the span takes `:first-child`, so a block after text (`- Intro\n  ## Next`) keeps
 *  the top margin it would have dropped. */
function inlineRuns(
  node: Element,
  children: React.ReactNode,
  dir: TextDirection | undefined
): React.ReactNode {
  const rendered = Array.isArray(children) ? children : children === undefined ? [] : [children]
  // Why: the renderer drops only comments and doctypes, so the rest line up with rendered children one to one.
  const sources = node.children.filter((child) => child.type === 'element' || child.type === 'text')
  if (sources.length !== rendered.length) {
    return children
  }
  const out: React.ReactNode[] = []
  let run: React.ReactNode[] = []
  let runs = 0
  const flush = (): void => {
    if (run.length > 0) {
      out.push(
        <span key={`inline-run-${runs++}`} dir={dir}>
          {run}
        </span>
      )
    }
    run = []
  }
  sources.forEach((source, index) => {
    if (source.type === 'element' && endsInlineRun(source)) {
      flush()
      out.push(rendered[index])
    } else if (run.length === 0 && isBlank(source)) {
      // Leading whitespace (the checkbox gap, a loose item's newlines) stays in the list's direction.
      out.push(rendered[index])
    } else {
      run.push(rendered[index])
    }
  })
  flush()
  return out
}

export function MarkdownList({
  tag,
  node,
  start,
  className,
  children
}: {
  tag: 'ul' | 'ol'
  node?: Element
  start?: number
  className: string
  children?: React.ReactNode
}): React.JSX.Element {
  const dir = markdownNodeDirection(node, { majority: true })
  const content = (
    <MarkdownListDirectionContext.Provider value={dir}>
      {children}
    </MarkdownListDirectionContext.Provider>
  )
  const wideNumberIndent = tag === 'ol' ? orderedListWideNumberIndent(node) : undefined
  return tag === 'ol' ? (
    <ol
      start={start}
      dir={dir}
      className={className}
      style={wideNumberIndent ? { paddingInlineStart: wideNumberIndent } : undefined}
    >
      {content}
    </ol>
  ) : (
    <ul dir={dir} className={className}>
      {content}
    </ul>
  )
}

export function MarkdownListItem({
  node,
  value,
  className,
  children
}: {
  node?: Element
  value?: React.ComponentPropsWithoutRef<'li'>['value']
  className: string
  children?: React.ReactNode
}): React.JSX.Element {
  const listDir = useContext(MarkdownListDirectionContext)
  // Why: like a paragraph, an item with any Persian letter reads right to left even when English words outnumber them.
  const itemDir = markdownNodeDirection(node, { skipNestedLists: true })
  // Why: the <li> keeps the list's direction so its marker, number and checkbox stay on the list's edge.
  const mixedInList = itemDir !== undefined && listDir !== undefined && itemDir !== listDir
  return (
    <li value={value} className={className}>
      {node ? inlineRuns(node, children, mixedInList ? itemDir : undefined) : children}
    </li>
  )
}

export const MARKDOWN_TABLE_CELL_COMPONENTS: Pick<Components, 'th' | 'td'> = {
  th: ({ node, style, colSpan, rowSpan, children }) => (
    <th dir={markdownNodeDirection(node)} style={style} colSpan={colSpan} rowSpan={rowSpan}>
      {children}
    </th>
  ),
  td: ({ node, style, colSpan, rowSpan, children }) => (
    <td dir={markdownNodeDirection(node)} style={style} colSpan={colSpan} rowSpan={rowSpan}>
      {children}
    </td>
  )
}
