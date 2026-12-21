import type { ReactNode } from 'react'

/** How long streamed words take to fade in on the page. */
export const WORD_FADE_MS = 180

/** Draws streamed words, or a new inline unit (code, a file link), in a span that fades in as it
 *  mounts. Only the page fades (mobile-markdown-fade-in.web.tsx); native draws words at once. */
export const fadeInSpan: ((children: ReactNode, key: string) => ReactNode) | null = null
