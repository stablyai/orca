import { useEffect, useState } from 'react'
import { wslHostAddProgressMessage } from '@/runtime/hosts/wsl/add-wsl-host-progress-text'

/** What the Add of `distro` waits for now; null for no distro, or while main names nothing. */
export function useWslHostAddProgressText(distro: string | null): string | null {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    if (distro === null) {
      return
    }
    // Every window hears every Add's progress.
    const stop = window.api.runtimeEnvironments?.wslHosts?.onAddProgress?.((progress) => {
      if (progress.distro.toLowerCase() === distro.toLowerCase()) {
        setText(wslHostAddProgressMessage(progress))
      }
    })
    return () => {
      stop?.()
      setText(null)
    }
  }, [distro])
  return distro === null ? null : text
}
