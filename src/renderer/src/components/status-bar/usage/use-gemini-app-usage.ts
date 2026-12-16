import { useEffect, useState } from 'react'
import { isWebClientLocation } from '../../../app-shell/platform/web-client-location'
import type { GeminiAppUsage } from '../../../../../shared/agent-usage/gemini-app-usage'

export function useGeminiAppUsage(visible: boolean): GeminiAppUsage | null {
  const [value, setValue] = useState<GeminiAppUsage>({ status: 'loading' })
  const enabled = visible && !isWebClientLocation() && Boolean(window.api?.rateLimits?.watchGeminiApp)
  useEffect(() => {
    if (!enabled) {
      setValue({ status: 'loading' })
      return
    }
    return window.api.rateLimits.watchGeminiApp?.(setValue)
  }, [enabled])
  return enabled ? value : null
}
