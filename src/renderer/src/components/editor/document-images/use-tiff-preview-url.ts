import { useEffect, useState } from 'react'
import type { TiffPreviewResponse } from './tiff-preview.worker'

// A large scan decodes in a few seconds; a stuck decoder must not leave the tab loading forever.
const TIFF_PREVIEW_TIMEOUT_MS = 60_000

type TiffPreview = { url: string | null; failed: boolean }

/** A blob URL of the TIFF's first page as PNG, decoded off the main thread; null until ready. */
export function useTiffPreviewUrl(base64: string | null): TiffPreview {
  const [state, setState] = useState<{ source: string; preview: TiffPreview } | null>(null)
  useEffect(() => {
    if (base64 === null) {
      return
    }
    let url: string | null = null
    let settled = false
    const finish = (preview: TiffPreview): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      worker.terminate()
      setState({ source: base64, preview })
    }
    const worker = new Worker(new URL('./tiff-preview.worker.ts', import.meta.url), {
      type: 'module'
    })
    const timer = setTimeout(() => finish({ url: null, failed: true }), TIFF_PREVIEW_TIMEOUT_MS)
    worker.onmessage = ({ data }: MessageEvent<TiffPreviewResponse>) => {
      if (!data.ok) {
        finish({ url: null, failed: true })
        return
      }
      if (settled) {
        return
      }
      url = URL.createObjectURL(new Blob([data.png], { type: 'image/png' }))
      finish({ url, failed: false })
    }
    worker.onerror = () => finish({ url: null, failed: true })
    worker.postMessage(base64)
    return () => {
      settled = true
      clearTimeout(timer)
      worker.terminate()
      // Why: the revoked URL must not come back from state if this content returns later.
      setState(null)
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [base64])
  return base64 !== null && state?.source === base64 ? state.preview : { url: null, failed: false }
}
