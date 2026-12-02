import React, { createContext, useContext } from 'react'
import type { Element } from 'hast'
import type { Components } from 'react-markdown'

export type MarkdownTextDirection = 'rtl' | 'ltr'

// Strong RTL letters (Hebrew, Arabic/Persian/Urdu, Syriac, Thaana, NKo, Samaritan, Mandaic), excluding digits.
const RTL_LETTER_PATTERN =
  /[\u05D0-\u05EA\u05EF-\u05F2\u0620-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06EE-\u06EF\u06FA-\u06FC\u06FF\u0710-\u072F\u0750-\u077F\u0780-\u07A5\u07CA-\u07EA\u0800-\u0815\u0840-\u0858\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/
const ANY_LETTER_PATTERN = /\p{L}/u
const URL_OR_PATH_PATTERN = /^(?:https?:\/\/|file:\/\/|\/|\.\.?\/|[A-Za-z]:\\)/i

// Why: every block walks its own subtree on each streamed render, so a long list or table must not rescan itself whole.
const DIRECTION_SAMPLE_CHARS = 2000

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

function firstStrongDirection(text: string): MarkdownTextDirection | undefined {
  for (const char of text) {
    if (RTL_LETTER_PATTERN.test(char)) {
      return 'rtl'
    }
    if (ANY_LETTER_PATTERN.test(char)) {
      return 'ltr'
    }
  }
  return undefined
}

/** Detect natural paragraph direction from prose words, ignoring URLs/paths when RTL letters appear. */
export function detectMarkdownTextDirection(text: string): MarkdownTextDirection | undefined {
  if (!RTL_LETTER_PATTERN.test(text)) {
    return ANY_LETTER_PATTERN.test(text) ? 'ltr' : undefined
  }
  let rtlTokens = 0
  let ltrTokens = 0
  let firstStrong: MarkdownTextDirection | undefined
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
    const tokenDir = firstStrongDirection(token)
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
  budget: number
): number {
  for (const child of node.children) {
    if (child.type === 'text') {
      if (child.value.length >= budget) {
        parts.push(child.value.slice(0, budget))
        return 0
      }
      if (child.value) {
        parts.push(child.value)
        budget -= child.value.length
      }
      continue
    }
    if (child.type !== 'element') {
      continue
    }
    if (
      SKIPPED_DIRECTION_TAGS.has(child.tagName) ||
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
    budget = collectProseText(child, parts, skipNestedLists, budget)
    if (budget === 0) {
      return 0
    }
    if (parts.length > before && BLOCK_SEPARATOR_TAGS.has(child.tagName)) {
      parts.push(' ')
    }
  }
  return budget
}

export function markdownNodeDirection(
  node?: Element,
  options?: { skipNestedLists?: boolean }
): MarkdownTextDirection | undefined {
  if (!node) {
    return undefined
  }
  const parts: string[] = []
  collectProseText(node, parts, options?.skipNestedLists === true, DIRECTION_SAMPLE_CHARS)
  return parts.length === 0 ? undefined : detectMarkdownTextDirection(parts.join(''))
}

const MarkdownListDirectionContext = createContext<MarkdownTextDirection | undefined>(undefined)

// Children that lay out as blocks (images and display math included) keep their own direction.
const BLOCK_RENDERED_TAGS = new Set([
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
  'figure',
  'img'
])

/** Stays outside an isolated run: blocks, images and the task checkbox, plus <br> so each line isolates. */
function endsInlineRun(child: Element): boolean {
  const className = child.properties.className
  return (
    BLOCK_RENDERED_TAGS.has(child.tagName) ||
    child.tagName === 'input' ||
    child.tagName === 'br' ||
    (Array.isArray(className) && className.includes('block')) ||
    (child.tagName === 'a' &&
      child.children.some(
        (grandchild) => grandchild.type === 'element' && grandchild.tagName === 'img'
      ))
  )
}

/** Whitespace, including the word groups streaming wraps it in. */
function isBlank(child: Element['children'][number]): boolean {
  if (child.type === 'text') {
    return child.value.trim() === ''
  }
  return child.type === 'element' && child.tagName === 'span' && child.children.every(isBlank)
}

/** Wraps each run of inline children in an isolate with the item's direction; blocks set their own. */
function isolateInlineRuns(
  node: Element,
  children: React.ReactNode,
  dir: MarkdownTextDirection
): React.ReactNode {
  const rendered = Array.isArray(children) ? children : children === undefined ? [] : [children]
  // Why: the renderer drops only comments and doctypes, so the rest line up with rendered children one to one.
  const sources = node.children.filter((child) => child.type === 'element' || child.type === 'text')
  if (sources.length !== rendered.length) {
    return children
  }
  const out: React.ReactNode[] = []
  let run: React.ReactNode[] = []
  let runHasContent = false
  const flush = (): void => {
    if (runHasContent) {
      out.push(
        <span key={`dir-run-${out.length}`} dir={dir}>
          {run}
        </span>
      )
    } else {
      out.push(...run)
    }
    run = []
    runHasContent = false
  }
  sources.forEach((source, index) => {
    if (source.type === 'element' && endsInlineRun(source)) {
      flush()
      out.push(rendered[index])
      return
    }
    run.push(rendered[index])
    runHasContent ||= !isBlank(source)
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
  const dir = markdownNodeDirection(node)
  const content = (
    <MarkdownListDirectionContext.Provider value={dir}>
      {children}
    </MarkdownListDirectionContext.Provider>
  )
  return tag === 'ol' ? (
    <ol start={start} dir={dir} className={className}>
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
  const itemDir = markdownNodeDirection(node, { skipNestedLists: true })
  // Why: the <li> keeps the list's direction so its marker, number and checkbox stay on the list's edge.
  const mixedInList =
    node !== undefined && itemDir !== undefined && listDir !== undefined && itemDir !== listDir
  return (
    <li value={value} className={className}>
      {mixedInList ? isolateInlineRuns(node, children, itemDir) : children}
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
