import { scrollRichMarkdownElementIntoView } from '../../rich-markdown/viewport/rich-markdown-viewport'
import { revealMarkdownNavigationDetails } from './markdown-navigation-details'
import { default as MarkdownHeadingSlugger } from 'github-slugger'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { escapeRawTextTags, remarkGfmTagFilter } from '#shared/markdown/remark-gfm-tag-filter'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'

const INLINE_MATH_SELECTOR = '[data-type="inline-math"][data-latex]'
const INLINE_HTML_SELECTOR = '[data-raw-markdown-html-inline]'
// Why: a full parse per chip stalls long documents, so only ambiguous chips reach the parser.
const PLAIN_INLINE_HTML =
  /^<(?:!--(?!-?>)[\s\S]*--|\/[a-z][a-z0-9-]*|[a-z][a-z0-9-]*(?: +[a-z_:][\w.:-]*(?:="[^"]*")?)* *\/?)>$/i
const inlineHtmlParser = unified().use(remarkParse).use(remarkGfmTagFilter).freeze()

// Why: HTML chips also hold text Preview shows, such as `<your_token>` or a filtered `<title>`.
function isHtmlInPreview(source: string): boolean {
  if (PLAIN_INLINE_HTML.test(source)) {
    return escapeRawTextTags(source).startsWith('<')
  }
  const tree = inlineHtmlParser.parse(`x${source}`)
  inlineHtmlParser.runSync(tree)
  const [paragraph] = tree.children
  return (
    paragraph?.type === 'paragraph' &&
    paragraph.children.some((child) => child.type === 'html' && child.value.startsWith('<'))
  )
}

function headingAnchorText(node: Node, dropHtml: boolean): string {
  if (node instanceof Element && node.matches(INLINE_MATH_SELECTOR)) {
    // Preview slugs the LaTeX before KaTeX adds its visual and accessible text.
    return node.getAttribute('data-latex') ?? ''
  }
  if (
    dropHtml &&
    node instanceof Element &&
    node.matches(INLINE_HTML_SELECTOR) &&
    isHtmlInPreview(node.textContent ?? '')
  ) {
    return ''
  }
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? ''
  }
  return Array.from(node.childNodes, (child) => headingAnchorText(child, dropHtml)).join('')
}

function findHeadingBySlug(
  headings: NodeListOf<HTMLElement>,
  slug: string,
  dropHtml: boolean
): HTMLElement | null {
  const slugger = new MarkdownHeadingSlugger()
  for (const heading of headings) {
    const text = heading.querySelector(`${INLINE_MATH_SELECTOR}, ${INLINE_HTML_SELECTOR}`)
      ? headingAnchorText(heading, dropHtml)
      : (heading.textContent ?? '')
    if (slugger.slug(text) === slug) {
      return heading
    }
  }
  return null
}

// Match preview suffixes for duplicate headings so anchors resolve to the same heading.
export function scrollToAnchorInEditor(
  root: HTMLElement | null,
  anchor: string
): HTMLElement | null {
  if (!root) {
    return null
  }
  // Why: per the HTML spec, `#` and an unmatched `#top` go to the top of the document, as Preview does.
  const scrollToTop = (): null => {
    const editor = root.querySelector<HTMLElement>('.rich-markdown-editor')
    if (editor) {
      scrollRichMarkdownElementIntoView(editor, {
        behavior: motionSafeScrollBehavior(),
        block: 'start'
      })
    }
    return null
  }
  if (!anchor) {
    return scrollToTop()
  }
  let decoded = anchor
  try {
    decoded = decodeURIComponent(anchor)
  } catch {
    // Malformed %-escapes: fall back to the raw fragment.
  }
  const headings = root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')
  // Why: a [[doc#heading]] link slugs the raw heading text, tags included.
  const heading =
    findHeadingBySlug(headings, decoded, true) ?? findHeadingBySlug(headings, decoded, false)
  if (heading) {
    revealMarkdownNavigationDetails(heading)
    scrollRichMarkdownElementIntoView(heading, {
      behavior: motionSafeScrollBehavior(),
      block: 'start'
    })
    return heading
  }
  return decoded.toLowerCase() === 'top' ? scrollToTop() : null
}
