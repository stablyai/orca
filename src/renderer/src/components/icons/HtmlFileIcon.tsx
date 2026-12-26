import type React from 'react'
import { cn } from '@/lib/class-names'

/** Building blocks for a rendered HTML file. Edges sit on a 12 px grid so the gaps stay sharp in a tab. */
export function HtmlFileIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 12 12"
      fill="currentColor"
      aria-hidden
      className={cn('shrink-0 text-html-file-icon', className)}
    >
      <path d="M1 2.3Q1 1 2.3 1H6V6H1ZM1 8H6V11H2.3Q1 11 1 9.7Z" />
      <path d="M8 1H9.7Q11 1 11 2.3V4H8ZM8 6H11V8A3 3 0 0 1 8 11Z" />
    </svg>
  )
}
