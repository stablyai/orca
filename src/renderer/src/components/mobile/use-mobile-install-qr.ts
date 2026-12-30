import { useEffect, useState } from 'react'
import type { Platform } from './MobileHero'
import { getInstallCopy } from './mobile-platform-copy'
import type { MobilePageStage } from './mobile-page-stage'

async function renderQrDataUrl(text: string): Promise<string> {
  const [{ createQrMatrix }, { renderQrBrowserPngDataUrl }] = await Promise.all([
    import('#shared/qr/qr'),
    import('@/lib/remote-pairing/qr-canvas-data-url')
  ])
  return renderQrBrowserPngDataUrl(createQrMatrix(text, 'M'), { margin: 2, width: 232 })
}

export function useMobileInstallQr(
  stage: MobilePageStage | null,
  platform: Platform
): string | null {
  const [installQrUrl, setInstallQrUrl] = useState<string | null>(null)

  // Generate only during the flow and hide stale platform images while their replacement renders.
  useEffect(() => {
    if (stage !== 'flow') {
      return
    }
    setInstallQrUrl(null)
    let cancelled = false
    void (async () => {
      try {
        const dataUrl = await renderQrDataUrl(getInstallCopy(platform).url)
        if (!cancelled) {
          setInstallQrUrl(dataUrl)
        }
      } catch {
        if (!cancelled) {
          setInstallQrUrl(null)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [platform, stage])

  return installQrUrl
}
