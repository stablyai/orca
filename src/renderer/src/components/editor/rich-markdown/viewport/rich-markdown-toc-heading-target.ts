import { splitMarkdownDocLinkText } from '../../markdown/documents/markdown-doc-links'
import type { MarkdownTocItem } from '../../markdown/navigation/markdown-table-of-contents'
import { ASCII_PUNCTUATION_ESCAPE } from '../../markdown/source-scanning/markdown-link-destination'
import { foldWhitespace } from '../../../../../../shared/text/whitespace-folding'

// Match all TOC levels, including h4/h5, so every listed heading can resolve.
const RICH_MARKDOWN_TOC_HEADING_SELECTOR = 'h1, h2, h3, h4, h5'

// Image node views render alt text as an attribute, but the TOC title includes it.
function headingText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? ''
  }
  if (!(node instanceof Element)) {
    return ''
  }
  if (node.tagName === 'IMG') {
    return node.getAttribute('alt') ?? ''
  }
  // Why: KaTeX renders a formula as several text copies; the TOC title keeps its `$…$` source, unescaped.
  if (node.matches('[data-type="inline-math"][data-latex]')) {
    const latex = node.getAttribute('data-latex') ?? ''
    return `$${latex.replace(ASCII_PUNCTUATION_ESCAPE, '$1')}$`
  }
  return Array.from(node.childNodes, headingText).join('')
}

function matchingTitle(value: string): string {
  return foldWhitespace(
    splitMarkdownDocLinkText(value)
      .map((part) => (part.type === 'text' ? part.value : part.label))
      .join('')
      // An underline is `++text++` in the TOC title and <u> here; order still tells `C` from `C++`.
      .replaceAll('+', '')
  )
}

// Raw HTML tags render as their source text here, which the displayed title leaves out.
function itemMatchingTitle(item: MarkdownTocItem): string {
  return matchingTitle(item.richEditorTitle ?? item.title)
}

export function findRichMarkdownTocHeadingTarget(
  container: ParentNode,
  items: readonly MarkdownTocItem[],
  id: string
): HTMLElement | undefined {
  const target = items.find((item) => item.id === id)
  if (!target) {
    return undefined
  }

  const title = itemMatchingTitle(target)
  const sameTitleIndex = items
    .filter((item) => itemMatchingTitle(item) === title)
    .findIndex((item) => item.id === target.id)
  let remaining = Math.max(0, sameTitleIndex)
  for (const candidate of container.querySelectorAll<HTMLElement>(
    RICH_MARKDOWN_TOC_HEADING_SELECTOR
  )) {
    if (matchingTitle(headingText(candidate)) === title) {
      if (remaining === 0) {
        return candidate
      }
      remaining -= 1
    }
  }
  return undefined
}
