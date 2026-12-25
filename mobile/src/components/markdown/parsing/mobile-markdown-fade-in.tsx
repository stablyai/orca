import type { ReactNode } from 'react'

/** How long streamed words take to fade in on the page. */
export const WORD_FADE_MS = 180

/** Draws streamed words, or a new inline unit (code, a file link), in a span that fades in as it
 *  mounts. Only the page fades (mobile-markdown-fade-in.web.tsx); native draws words at once. */
export const fadeInSpan: ((children: ReactNode, key: string) => ReactNode) | null = null

/** Whether streamed words fade here: never on native, so it reads no motion setting. */
export function useWordFadeAllowed(): boolean {
  return false
}

/** The same fade for a view that mounts with streamed words, as a list item's marker does. */
export const fadeInRef: ((node: unknown) => void) | null = null
