import { useEffect, useState } from 'react'

/** Whether this computer keeps its screen on to stay awake, whatever the setting says. */
export function useComputerNeedsScreenOn(): boolean {
  const [needsScreenOn, setNeedsScreenOn] = useState(false)
  useEffect(() => {
    let mounted = true
    void window.api.agentAwake
      .needsScreenOn()
      .then((needed) => {
        if (mounted) {
          setNeedsScreenOn(needed)
        }
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [])
  return needsScreenOn
}
