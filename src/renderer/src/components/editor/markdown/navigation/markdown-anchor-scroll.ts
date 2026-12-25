import { scrollRichMarkdownElementIntoView } from '../../rich-markdown/viewport/rich-markdown-viewport'
import { revealMarkdownNavigationDetails } from './markdown-navigation-details'
import { default as MarkdownHeadingSlugger } from 'github-slugger'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'

// Match preview suffixes for duplicate headings so anchors resolve to the same heading.
export function scrollToAnchorInEditor(
  root: HTMLElement | null,
  anchor: string,
  recordJump = true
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
    if (slugger.slug(heading.textContent ?? '') === decoded) {
      revealMarkdownNavigationDetails(heading)
      scrollRichMarkdownElementIntoView(
        heading,
        {
          behavior: motionSafeScrollBehavior(),
          block: 'start'
        },
        recordJump
      )
      return heading
    }
  }
  return null
}
