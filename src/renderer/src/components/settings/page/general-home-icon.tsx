import type React from 'react'
import type { LucideProps } from 'lucide-react'

export function GeneralHomeIcon({
  className,
  size,
  color = 'currentColor',
  strokeWidth = 2,
  absoluteStrokeWidth,
  ...props
}: LucideProps): React.JSX.Element {
  const numericSize = Number(size ?? 24)
  const numericStrokeWidth = Number(strokeWidth)
  const resolvedStrokeWidth =
    absoluteStrokeWidth &&
    Number.isFinite(numericSize) &&
    numericSize > 0 &&
    Number.isFinite(numericStrokeWidth)
      ? (numericStrokeWidth * 24) / numericSize
      : strokeWidth

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke={color}
      strokeWidth={resolvedStrokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M3.5 10.6c0-.85.4-1.65 1.08-2.16l6.1-4.58a2.2 2.2 0 0 1 2.64 0l6.1 4.58c.68.51 1.08 1.31 1.08 2.16V18a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-7.4Z" />
      <path d="M9.5 21v-5.2a2.5 2.5 0 0 1 5 0V21" />
    </svg>
  )
}
