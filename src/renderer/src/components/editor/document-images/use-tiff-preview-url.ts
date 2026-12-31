import { useEffect, useState } from 'react'
import type { TiffPreviewResponse } from './tiff-preview.worker'

// A large scan decodes in a few seconds; a stuck decoder must not leave the tab loading forever.
const TIFF_PREVIEW_TIMEOUT_MS = 60_000

type TiffPreview = { url: string | null; failed: boolean }

// One decode at a time across every viewer: each holds a full-size image, and a diff mounts two.
let decodes: Promise<void> = Promise.resolve()

/** `turn` resolves once every earlier decode has ended; `release` ends this one. */
// Why: outside the hook, where React Compiler would inline the read of `decodes` past its write.
function queueDecode(): { turn: Promise<void>; release: () => void } {
  let release = (): void => {}
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  const turn = decodes
  // Why: chained, so a viewer that closes while waiting cannot let the next one start early.
  decodes = turn.then(() => done)
  return { turn, release }
}

/** A blob URL of the TIFF's first page as PNG, decoded off the main thread; null until ready. */
export function useTiffPreviewUrl(base64: string | null): TiffPreview {
  const [state, setState] = useState<{ source: string; preview: TiffPreview } | null>(null)
  useEffect(() => {
    if (base64 === null) {
      return
    }
    let url: string | null = null
    let settled = false
    let worker: Worker | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const { turn, release } = queueDecode()
    const stop = (): void => {
      clearTimeout(timer)
      worker?.terminate()
      release()
    }
    const finish = (preview: TiffPreview): void => {
      if (settled) {
        return
      }
      settled = true
      stop()
      setState({ source: base64, preview })
    }
    void turn.then(() => {
      if (settled) {
        return
      }
      // Why: a worker that fails to start must still end its turn, or every later preview waits.
      try {
        worker = new Worker(new URL('./tiff-preview.worker.ts', import.meta.url), {
          type: 'module'
        })
        // Why: the deadline starts with the decode, so waiting behind another viewer costs none of it.
        timer = setTimeout(() => finish({ url: null, failed: true }), TIFF_PREVIEW_TIMEOUT_MS)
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
      } catch {
        finish({ url: null, failed: true })
      }
    })
    return () => {
      settled = true
      stop()
      // Why: the revoked URL must not come back from state if this content returns later.
      setState(null)
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [base64])
  return base64 !== null && state?.source === base64 ? state.preview : { url: null, failed: false }
}
