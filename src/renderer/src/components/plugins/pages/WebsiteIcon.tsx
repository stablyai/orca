import { useState } from 'react'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { cn } from '@/lib/class-names'
import { pinnedWebsiteImage, type PinnedWebsite } from '#shared/browser/pinned-websites'

/** The site's own icon or a chosen image in full color, else the first letter of its name on a soft tint. */
export function WebsiteIcon({
  site,
  size,
  className
}: {
  site: Pick<PinnedWebsite, 'name' | 'icon' | 'iconUrl' | 'customIconUrl' | 'color'>
  size: number
  className?: string
}): React.JSX.Element {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const style = { width: size, height: size }
  const src = pinnedWebsiteImage(site)
  if (src && src !== failedUrl) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        decoding="async"
        style={style}
        className={cn('shrink-0 rounded-[22%] object-contain', className)}
        onError={() => setFailedUrl(src)}
      />
    )
  }
  const letter = Array.from(site.name.trim())[0]?.toLocaleUpperCase() ?? '?'
  return (
    <span aria-hidden style={style} className={cn('inline-flex shrink-0', className)}>
      <RepoIconGlyph
        repoIcon={{ type: 'letters', text: letter }}
        color={site.color}
        className="size-full"
      />
    </span>
  )
}
