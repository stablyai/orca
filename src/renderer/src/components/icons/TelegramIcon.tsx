import React from 'react'

export function TelegramIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M21.45 4.24a1.2 1.2 0 0 0-1.26-.17L2.86 11.13c-1.08.43-1.06 1.07-.19 1.35l4.43 1.38 10.27-6.48c.48-.3.92-.13.56.19l-8.32 7.51-.32 4.54c.46 0 .66-.21.92-.46l2.19-2.12 4.54 3.35c.84.46 1.44.22 1.65-.78l2.99-14.1c.24-.97-.06-1.45-.13-1.27Z" />
    </svg>
  )
}
