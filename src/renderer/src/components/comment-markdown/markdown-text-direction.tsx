import React, { createContext, useContext } from 'react'
import type { Element } from 'hast'
import type { Components } from 'react-markdown'
import { cn } from '@/lib/class-names'

export type MarkdownTextDirection = 'rtl' | 'ltr'

// Strong RTL letters (Hebrew, Arabic/Persian/Urdu, Syriac, Thaana, NKo, Samaritan, Mandaic), excluding digits.
const RTL_LETTER_PATTERN =
  /[\u05D0-\u05EA\u05EF-\u05F2\u0620-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06EE-\u06EF\u06FA-\u06FC\u06FF\u0710-\u072F\u0750-\u077F\u0780-\u07A5\u07CA-\u07EA\u0800-\u0815\u0840-\u0858\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/
const ANY_LETTER_PATTERN = /\p{L}/u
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
  if (rtlTokens === 0 && ltrTokens === 0) {
    return firstStrongDirection(text)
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

function collectProseText(node: Element, parts: string[], skipNestedLists: boolean): void {
  for (const child of node.children) {
    if (child.type === 'text') {
      if (child.value) {
        parts.push(child.value)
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
    collectProseText(child, parts, skipNestedLists)
    if (parts.length > before && BLOCK_SEPARATOR_TAGS.has(child.tagName)) {
      parts.push(' ')
    }
  }
}

export function markdownNodeDirection(
  node?: Element,
  options?: { skipNestedLists?: boolean }
): MarkdownTextDirection | undefined {
  if (!node) {
    return undefined
  }
  const parts: string[] = []
  collectProseText(node, parts, options?.skipNestedLists === true)
  return parts.length === 0 ? undefined : detectMarkdownTextDirection(parts.join(''))
}

const MarkdownListDirectionContext = createContext<MarkdownTextDirection | undefined>(undefined)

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
  // Keep markers on the list's edge while letting opposite-direction items order their own runs.
  const mixedInList = itemDir !== undefined && listDir !== undefined && itemDir !== listDir
  return (
    <li
      value={value}
      className={cn(
        className,
        mixedInList && '[unicode-bidi:plaintext]',
        mixedInList && (listDir === 'rtl' ? 'text-right' : 'text-left')
      )}
    >
      {children}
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
