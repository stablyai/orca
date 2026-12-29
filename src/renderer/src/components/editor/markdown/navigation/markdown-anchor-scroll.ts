import { scrollRichMarkdownElementIntoView } from '../../rich-markdown/viewport/rich-markdown-viewport'
import { revealMarkdownNavigationDetails } from './markdown-navigation-details'
import { default as MarkdownHeadingSlugger } from 'github-slugger'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'

const INLINE_MATH_SELECTOR = '[data-type="inline-math"][data-latex]'

function headingAnchorText(node: Node): string {
  if (node instanceof Element && node.matches(INLINE_MATH_SELECTOR)) {
    // Preview slugs the LaTeX before KaTeX adds its visual and accessible text.
    return node.getAttribute('data-latex') ?? ''
  }
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? ''
  }
  return Array.from(node.childNodes, headingAnchorText).join('')
}

// Match preview suffixes for duplicate headings so anchors resolve to the same heading.
export function scrollToAnchorInEditor(
  root: HTMLElement | null,
  anchor: string
): HTMLElement | null {
  if (!root || !anchor) {
    return null
  }
  let decoded = anchor
  try {
    decoded = decodeURIComponent(anchor)
  } catch {
    // Malformed %-escapes: fall back to the raw fragment.
  }
  const headings = root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')
  const slugger = new MarkdownHeadingSlugger()
  for (const heading of headings) {
    const text = heading.querySelector(INLINE_MATH_SELECTOR)
      ? headingAnchorText(heading)
      : (heading.textContent ?? '')
    if (slugger.slug(text) === decoded) {
      revealMarkdownNavigationDetails(heading)
      scrollRichMarkdownElementIntoView(heading, {
        behavior: motionSafeScrollBehavior(),
        block: 'start'
      })
      return heading
    }
  }
  return null
}
