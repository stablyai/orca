import React from 'react'

/** Local patch (item 188): monochrome glyph for the built-in Matter task source. */
export function MatterIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 19V5l8 8 8-8v14" />
    </svg>
  )
}
