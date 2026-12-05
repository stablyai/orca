import React from 'react'

import { cn } from '@/lib/class-names'

type LinearStatusIconProps = {
  type?: string | null
  color?: string | null
  className?: string
  label?: string
}

const VALID_HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/

function resolveStrokeColor(color?: string | null, fallback = 'currentColor'): string {
  if (color && VALID_HEX_COLOR.test(color.trim())) {
    return color.trim()
  }
  return fallback
}

// Geometric Linear workflow state glyphs (matching BidChex's 14x14 SVG indicators).
export function LinearStatusIcon({
  type,
  color,
  className,
  label
}: LinearStatusIconProps): React.JSX.Element {
  const normalized = (type ?? '').toLowerCase()
  const resolvedColor = resolveStrokeColor(color)

  if (normalized === 'completed') {
    const fill = resolveStrokeColor(color, 'var(--git-decoration-added)')
    return (
      <svg
        viewBox="0 0 14 14"
        fill="none"
        aria-hidden={label ? undefined : 'true'}
        aria-label={label}
        className={cn('size-3.5 shrink-0', className)}
      >
        <circle cx="7" cy="7" r="5.5" fill={fill} />
        <path
          d="M4.6 7.15L6.25 8.8L9.45 5.4"
          stroke="var(--background)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  if (normalized === 'started') {
    const stroke = resolveStrokeColor(color, 'var(--git-decoration-modified)')
    return (
      <svg
        viewBox="0 0 14 14"
        fill="none"
        aria-hidden={label ? undefined : 'true'}
        aria-label={label}
        className={cn('size-3.5 shrink-0', className)}
      >
        <circle cx="7" cy="7" r="5.5" stroke={stroke} strokeWidth="1.4" />
        <path d="M7 3.2A3.8 3.8 0 0 1 7 10.8V3.2Z" fill={stroke} />
      </svg>
    )
  }

  if (normalized === 'backlog') {
    const stroke = resolveStrokeColor(color, 'var(--muted-foreground)')
    return (
      <svg
        viewBox="0 0 14 14"
        fill="none"
        aria-hidden={label ? undefined : 'true'}
        aria-label={label}
        className={cn('size-3.5 shrink-0', className)}
      >
        <circle
          cx="7"
          cy="7"
          r="5.5"
          stroke={stroke}
          strokeWidth="1.4"
          strokeDasharray="2 2.2"
          strokeLinecap="round"
        />
      </svg>
    )
  }

  if (normalized === 'triage') {
    const stroke = resolveStrokeColor(color, 'var(--muted-foreground)')
    return (
      <svg
        viewBox="0 0 14 14"
        fill="none"
        aria-hidden={label ? undefined : 'true'}
        aria-label={label}
        className={cn('size-3.5 shrink-0', className)}
      >
        <circle
          cx="7"
          cy="7"
          r="5.5"
          stroke={stroke}
          strokeWidth="1.4"
          strokeDasharray="1.5 2"
          strokeLinecap="round"
        />
        <circle cx="7" cy="7" r="1.75" fill={stroke} />
      </svg>
    )
  }

  if (normalized === 'canceled' || normalized === 'cancelled') {
    const stroke = resolveStrokeColor(color, 'var(--muted-foreground)')
    return (
      <svg
        viewBox="0 0 14 14"
        fill="none"
        aria-hidden={label ? undefined : 'true'}
        aria-label={label}
        className={cn('size-3.5 shrink-0', className)}
      >
        <circle cx="7" cy="7" r="5.5" stroke={stroke} strokeWidth="1.4" />
        <path d="M5 5L9 9M9 5L5 9" stroke={stroke} strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  }

  // Default: unstarted (Todo) hollow circle
  return (
    <svg
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden={label ? undefined : 'true'}
      aria-label={label}
      className={cn('size-3.5 shrink-0 text-muted-foreground', className)}
    >
      <circle cx="7" cy="7" r="5.5" stroke={resolvedColor} strokeWidth="1.4" />
    </svg>
  )
}
