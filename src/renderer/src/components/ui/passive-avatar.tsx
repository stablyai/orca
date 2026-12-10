import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import {
  allowPassiveRemoteMedia,
  isRemoteMediaUrl
} from '../../../../shared/privacy/privacy-policy'
import type { ComponentProps } from 'react'

export function PassiveAvatar({
  src,
  alt,
  name,
  title,
  outline,
  className,
  ...props
}: ComponentProps<'img'> & { name?: string; outline?: 'background' | 'muted' }): React.JSX.Element {
  const allowed = useAppStore((s) => allowPassiveRemoteMedia(s.settings))
  const avatarClass = cn(
    'rounded-full',
    outline === 'background' && 'border border-background',
    outline === 'muted' && 'border border-border/40',
    className
  )
  if (allowed || !isRemoteMediaUrl(src)) {
    return <img src={src} alt={alt} title={title} className={avatarClass} {...props} />
  }
  const label = name || alt || title
  const initial = Array.from(label?.trim() ?? '')[0]?.toUpperCase()
  return (
    <span
      title={title}
      {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })}
      className={cn(
        'inline-flex items-center justify-center bg-muted text-2xs font-medium',
        avatarClass
      )}
    >
      {initial || '?'}
    </span>
  )
}
