import React from 'react'

/**
 * MiMo has no bundled brand asset, so Orca draws the mark itself: the Xiaomi orange block with
 * an "MI" glyph, kept monochrome-safe by using currentColor for the strokes.
 */
export function XiaomiMimoIcon({
  size = 14,
  className
}: {
  size?: number
  className?: string
}): React.JSX.Element {
  return (
    <svg
      className={className}
      height={size}
      width={size}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect x="1" y="1" width="22" height="22" rx="5" fill="#FF6900" />
      <path
        d="M5.5 17.5V7.5l4.2 6 4.2-6v10"
        fill="none"
        stroke="#fff"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M17.5 7.5v10" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}
