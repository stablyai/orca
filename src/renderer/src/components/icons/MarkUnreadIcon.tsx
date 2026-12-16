import type React from 'react'

/** Rounded square with an unread ring at its top-right corner, drawn on lucide's 24 px grid and 2 px stroke (lucide has none). */
export function MarkUnreadIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <path d="M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6" />
      <circle cx="18" cy="6" r="3" />
    </svg>
  )
}
