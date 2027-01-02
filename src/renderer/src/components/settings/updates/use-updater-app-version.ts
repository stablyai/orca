import { useEffect, useState } from 'react'

/** Loads the installed desktop app version on demand for update controls and search gates. */
export function useUpdaterAppVersion(enabled = true): string | null {
  const [appVersion, setAppVersion] = useState<string | null>(null)
  useEffect(() => {
    if (!enabled) {
      return
    }
    let cancelled = false
    void window.api.updater.getVersion().then(
      (version) => {
        if (!cancelled) {
          setAppVersion(version)
        }
      },
      () => {}
    )
    return () => {
      cancelled = true
    }
  }, [enabled])
  return appVersion
}
