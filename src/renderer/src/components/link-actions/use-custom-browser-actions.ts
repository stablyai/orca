import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { CustomBrowser } from '../../../../shared/browser/navigation/custom-browser'

export function useCustomBrowserActions(url: string | undefined) {
  const [browsers, setBrowsers] = useState<CustomBrowser[]>([])
  useEffect(() => {
    let disposed = false
    if (!url || !window.api.shell.listCustomBrowsers) {
      return
    }
    void window.api.shell
      .listCustomBrowsers()
      .then((value) => {
        if (!disposed) {
          setBrowsers(value)
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          toast.error(String(error))
        }
      })
    return () => {
      disposed = true
    }
  }, [url])
  return url
    ? browsers.map((browser) => ({
        id: browser.id,
        label: browser.name,
        run: () => {
          void window.api.shell
            .openCustomBrowser?.(browser.id, url)
            .catch((error: unknown) => toast.error(String(error)))
        }
      }))
    : []
}
