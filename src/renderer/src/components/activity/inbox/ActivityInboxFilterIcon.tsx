import React from 'react'

/** Three slider tracks with hollow knobs (right, left, middle): lucide's grid and stroke, as no lucide icon draws this. */
export function ActivityInboxFilterIcon(props: React.ComponentProps<'svg'>): React.JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      <path d="M3 6h11" />
      <path d="M20 6h1" />
      <circle cx="17" cy="6" r="2" />
      <path d="M3 12h1" />
      <path d="M10 12h11" />
      <circle cx="7" cy="12" r="2" />
      <path d="M3 18h6" />
      <path d="M15 18h6" />
      <circle cx="12" cy="18" r="2" />
    </svg>
  )
}
