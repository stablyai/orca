import type React from 'react'

/** WeCom's mark: a chat bubble with the company's two dots. Drawn, not fetched, like other brands here. */
export function WeComIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      className={className}
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M4.2 3.6h15.6c1.1 0 2 .9 2 2v9.2c0 1.1-.9 2-2 2H12l-5 3.2v-3.2H4.2c-1.1 0-2-.9-2-2V5.6c0-1.1.9-2 2-2Z"
        fill="currentColor"
        fillOpacity="0.16"
      />
      <path
        d="M4.2 3.6h15.6c1.1 0 2 .9 2 2v9.2c0 1.1-.9 2-2 2H12l-5 3.2v-3.2H4.2c-1.1 0-2-.9-2-2V5.6c0-1.1.9-2 2-2Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="9.2" cy="10.2" r="1.35" fill="currentColor" />
      <circle cx="14.8" cy="10.2" r="1.35" fill="currentColor" />
    </svg>
  )
}
