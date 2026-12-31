import { useEffect } from 'react'
import { showsWorkspaceSidebarForView } from '@/components/app-rail/app-rail-layout'
import { trackWithResult } from '@/diagnostics/telemetry/telemetry'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useThreadsViewTelemetry(scroller: HTMLElement | null): void {
  const showingSidebar = useAppStoreKey('activeView', showsWorkspaceSidebarForView)
  const eligible = useAppStoreKey(
    'settings',
    (settings) =>
      settings?.telemetry?.optedIn === true && settings.unifiedSidebarIntro !== 'preview'
  )
  useEffect(() => {
    if (!scroller || !showingSidebar || !eligible || typeof IntersectionObserver !== 'function') {
      return
    }
    return observeThreadsView(scroller)
  }, [scroller, showingSidebar, eligible])
}

function observeThreadsView(scroller: HTMLElement): () => void {
  let pending = false
  let visible = false
  let disposed = false
  const report = (): void => {
    if (disposed || pending || !visible || !getWindowParkVisible()) {
      return
    }
    pending = true
    void trackWithResult('unified_sidebar_threads_viewed', {}).then((recorded) => {
      pending = false
      if (!disposed && recorded !== false) {
        stop()
      }
    })
  }
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1)
      visible = !!entry?.isIntersecting && entry.intersectionRatio > 0
      report()
    },
    { threshold: 0.001 }
  )
  observer.observe(scroller)
  const unsubscribe = subscribeWindowParkVisibility(report)
  function stop(): void {
    if (!disposed) {
      disposed = true
      observer.disconnect()
      unsubscribe()
    }
  }
  return stop
}
