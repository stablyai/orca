import { useState } from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { PluginHostImage } from '../../../../../shared/plugins/images/plugin-image-url'

/** A verified plugin picture that fills its positioned parent: a shimmer while it downloads, and
 *  `fallback` when there is none or it can't load. */
export function PluginImage({
  image,
  alt = '',
  lazy = false,
  className,
  fallback
}: {
  image: PluginHostImage | undefined
  alt?: string
  lazy?: boolean
  className?: string
  fallback: React.ReactNode
}): React.JSX.Element {
  const [settled, setSettled] = useState<{ url: string; failed: boolean } | null>(null)
  const current = settled && settled.url === image?.url ? settled : null
  if (!image || current?.failed) {
    return <>{fallback}</>
  }
  return (
    <>
      <img
        src={image.url}
        alt={alt}
        width={image.width}
        height={image.height}
        loading={lazy ? 'lazy' : undefined}
        decoding="async"
        className={cn('object-cover', className)}
        onLoad={() => setSettled({ url: image.url, failed: false })}
        onError={() => setSettled({ url: image.url, failed: true })}
      />
      {current ? null : (
        <span
          ref={observeOffscreenAnimation}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 transition-opacity delay-200 duration-0 data-animation-offscreen:opacity-0 starting:opacity-0"
        >
          <span className="palette-skeleton-bar block size-full" />
        </span>
      )}
    </>
  )
}
