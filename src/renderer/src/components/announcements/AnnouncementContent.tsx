import { useState } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { cn } from '@/lib/class-names'

/** A close button that stays readable over any picture. */
export const ON_IMAGE_CLOSE =
  'bg-black/60 text-white hover:bg-black/80 hover:text-white dark:hover:bg-black/80'

/** A GIF can't be paused, so people who asked for less motion get the text alone. */
export function useShowsPicture(): (url: string) => boolean {
  const reducedMotion = usePrefersReducedMotion()
  return (url) => !reducedMotion || !/\.gif$/i.test(new URL(url).pathname)
}

/** Holds its space while the picture loads, so nothing below it jumps. */
export function AnnouncementImage({
  src,
  onError,
  className
}: {
  src: string | undefined
  onError: () => void
  className?: string
}): React.JSX.Element {
  const [loaded, setLoaded] = useState<string>()
  const ready = loaded === src
  return (
    <div
      className={cn(
        'w-full overflow-hidden bg-foreground/8',
        !ready && 'motion-safe:animate-pulse',
        className
      )}
    >
      <img
        src={src}
        alt=""
        onLoad={() => setLoaded(src)}
        onError={onError}
        className={cn(
          'size-full object-cover transition-opacity duration-200',
          !ready && 'opacity-0'
        )}
      />
    </div>
  )
}
