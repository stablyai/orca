import { Globe } from 'lucide-react'
import { cn } from '@/lib/class-names'
import arcIcon from '@/assets/browser-brands/arc.svg'
import braveIcon from '@/assets/browser-brands/brave.svg'
import chromeIcon from '@/assets/browser-brands/chrome.svg'
import chromiumIcon from '@/assets/browser-brands/chromium.svg'
import edgeIcon from '@/assets/browser-brands/edge.svg'
import firefoxIcon from '@/assets/browser-brands/firefox.svg'
import safariIcon from '@/assets/browser-brands/safari.svg'
import vivaldiIcon from '@/assets/browser-brands/vivaldi.svg'

const BROWSER_BRAND_ICONS: Record<string, string> = {
  chrome: chromeIcon,
  chromium: chromiumIcon,
  brave: braveIcon,
  arc: arcIcon,
  edge: edgeIcon,
  firefox: firefoxIcon,
  safari: safariIcon,
  vivaldi: vivaldiIcon
}

type BrowserBrandIconProps = {
  family: string
  className?: string
}

/** Compact brand glyph for installed browser pickers; falls back to a neutral globe. */
export function BrowserBrandIcon({ family, className }: BrowserBrandIconProps): React.JSX.Element {
  const src = BROWSER_BRAND_ICONS[family]
  if (src) {
    return <img src={src} alt="" aria-hidden="true" className={cn('size-4 shrink-0', className)} />
  }
  return <Globe className={cn('size-4 shrink-0 text-muted-foreground', className)} />
}
