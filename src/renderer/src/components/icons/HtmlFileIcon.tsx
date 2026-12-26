import type React from 'react'
import { cn } from '@/lib/class-names'

/** A solid tile with `<` and `>` cut out, for a rendered HTML file. Drawn on a 12 px grid so it stays sharp in a tab. */
export function HtmlFileIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 12 12"
      fill="currentColor"
      fillRule="evenodd"
      aria-hidden
      className={cn('shrink-0 text-html-file-icon', className)}
    >
      <path d="M4 0H8A4 4 0 0 1 12 4V8A4 4 0 0 1 8 12H4A4 4 0 0 1 0 8V4A4 4 0 0 1 4 0ZM5 3 2 6 5 9ZM7 3 10 6 7 9Z" />
    </svg>
  )
}
