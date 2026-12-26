import { useState } from 'react'
import { Globe, Loader2 } from 'lucide-react'
import { HtmlFileIcon } from '@/components/icons/HtmlFileIcon'
import { cn } from '@/lib/class-names'
import { displayableFaviconUrl } from '../../../../../shared/browser/browser-favicon-url'

export function BrowserFavicon({
  faviconUrl,
  loading = false,
  isHtmlFile = false,
  className,
  fallbackClassName
}: {
  faviconUrl: string | null | undefined
  loading?: boolean
  /** A local HTML file without a favicon shows its own icon instead of the globe. */
  isHtmlFile?: boolean
  className?: string
  fallbackClassName?: string
}): React.JSX.Element {
  const displayUrl = displayableFaviconUrl(faviconUrl)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [previousLoading, setPreviousLoading] = useState(loading)

  // Retry after navigation settles, when cookies and connectivity may have recovered.
  if (previousLoading !== loading) {
    setPreviousLoading(loading)
    if (!loading) {
      setFailedUrl(null)
    }
  }

  // Reset on identity changes, including null, so returning to a previously failed URL retries.
  if (failedUrl !== null && failedUrl !== displayUrl) {
    setFailedUrl(null)
  }

  if (loading) {
    return (
      <Loader2
        className={cn('shrink-0 motion-safe:animate-spin', className, fallbackClassName)}
        aria-hidden="true"
      />
    )
  }

  if (displayUrl && failedUrl !== displayUrl) {
    return (
      <img
        src={displayUrl}
        alt=""
        aria-hidden
        draggable={false}
        decoding="async"
        loading="lazy"
        fetchPriority="low"
        className={cn('shrink-0 rounded-sm object-contain', className)}
        onError={() => setFailedUrl(displayUrl)}
      />
    )
  }

  if (isHtmlFile) {
    return <HtmlFileIcon className={className} />
  }

  return <Globe className={cn('shrink-0', className, fallbackClassName)} aria-hidden="true" />
}
