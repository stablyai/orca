import type React from 'react'
import { cn } from '@/lib/class-names'
import './bot-avatar.css'

/** A plain picture tile, apart from BotAvatar so a mascot row paints without the look pipeline. */
export function BotAvatarTileFrame({
  src,
  fallback,
  emojiFallback = false,
  className,
  style,
  children
}: {
  src: string | null
  fallback: React.ReactNode
  emojiFallback?: boolean
  className?: string
  style?: React.CSSProperties
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      style={style}
      className={cn(
        'relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted text-xs font-semibold text-foreground',
        src && 'border-0 bg-transparent',
        className
      )}
    >
      {src ? (
        <img
          src={src}
          alt=""
          decoding="async"
          draggable={false}
          className="size-full object-cover"
        />
      ) : emojiFallback && typeof fallback === 'string' ? (
        <span data-bot-avatar-emoji>{fallback}</span>
      ) : (
        fallback
      )}
      {children}
    </span>
  )
}
