import { useEffect, useState } from 'react'
import type { LinkAction } from './link-action-request'

/** Rows without a precheck show at once; checked rows stay hidden until their check passes. */
export function useLinkActionAvailability(action: LinkAction): boolean {
  const precheck = action.precheck
  const [result, setResult] = useState<{
    precheck: LinkAction['precheck']
    available: boolean
  }>(() => ({ precheck, available: precheck === undefined }))
  useEffect(() => {
    if (!precheck) {
      setResult({ precheck: undefined, available: true })
      return
    }
    let cancelled = false
    void precheck().then(
      (ok) => {
        if (!cancelled) {
          setResult({ precheck, available: ok })
        }
      },
      () => {
        if (!cancelled) {
          setResult({ precheck, available: false })
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [precheck])
  return precheck === undefined || (result.precheck === precheck && result.available)
}
