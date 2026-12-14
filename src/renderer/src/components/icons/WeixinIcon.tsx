import React from 'react'

/** Personal-Weixin mark: two chat bubbles, the platform's own green when colored by a brand tile. */
export function WeixinIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M9.2 3.6c-4 0-7.2 2.7-7.2 6 0 1.9 1.1 3.6 2.9 4.7l-.7 2.2 2.5-1.3c.8.2 1.6.4 2.5.4h.5a5.6 5.6 0 0 1-.3-1.8c0-3.3 3.1-6 7-6h.5c-.6-2.4-2.9-4.2-5.9-4.2Zm-2.6 2.9a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm5 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z" />
      <path d="M22 13.8c0-2.7-2.6-4.9-5.9-4.9s-5.9 2.2-5.9 4.9 2.6 4.9 5.9 4.9c.7 0 1.4-.1 2-.3l2 1.1-.6-1.8c1.5-.9 2.5-2.3 2.5-3.9Zm-7.9-1.4a.8.8 0 1 1 0 1.7.8.8 0 0 1 0-1.7Zm4 0a.8.8 0 1 1 0 1.7.8.8 0 0 1 0-1.7Z" />
    </svg>
  )
}
