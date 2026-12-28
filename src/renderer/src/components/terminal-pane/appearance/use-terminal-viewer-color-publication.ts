import { useEffect } from 'react'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import { publishTerminalViewAttributesAtAppStart } from './terminal-view-attributes-startup'
import { subscribeToPublishedTerminalViewAttributes } from './terminal-view-attributes-publisher'
import { remoteRuntimeTerminalColorPush } from '../../../runtime/hosted-terminals/streams/remote-runtime-terminal-color-push'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'

/** Reports this window's terminal theme to its own host and to every paired host. */
export function useTerminalViewerColorPublication(): void {
  const settings = useAppStoreKey('settings')
  // Why: a contrast-theme change re-publishes once the palette cache has refreshed.
  const forcedColors = useForcedColorsPalette()

  // Publish without open panes so hosts receive theme changes; deduplication makes unrelated preference edits free.
  useEffect(() => {
    if (!settings) {
      return
    }
    const publish = (): void => {
      publishTerminalViewAttributesAtAppStart(settings, getSystemPrefersDark())
    }
    publish()
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', publish)
    return () => mq.removeEventListener('change', publish)
  }, [settings, forcedColors])

  useEffect(() => {
    const unsubscribe = subscribeToPublishedTerminalViewAttributes(
      remoteRuntimeTerminalColorPush.setAttributes
    )
    window.addEventListener('focus', remoteRuntimeTerminalColorPush.pushToAllHosts)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', remoteRuntimeTerminalColorPush.pushToAllHosts)
    }
  }, [])
}
