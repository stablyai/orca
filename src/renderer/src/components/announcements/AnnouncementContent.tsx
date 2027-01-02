import { useState } from 'react'
import { X } from 'lucide-react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { cn } from '@/lib/class-names'

/** A close button that stays readable over any picture. */
export const ON_IMAGE_CLOSE =
  'bg-black/60 text-white hover:bg-black/80 hover:text-white dark:hover:bg-black/80'

export function DismissIconButton({
  label,
  onClick,
  className
}: {
  label: string
  onClick: () => void
  className?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        'inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-[color,background-color,opacity] hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:hover:bg-accent/50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:size-3',
        className
      )}
    >
      <X aria-hidden="true" />
    </button>
  )
}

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
