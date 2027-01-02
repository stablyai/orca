import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import {
  ZOOM_LEVEL_CHANGED_EVENT,
  type ZoomLevelChangedEventDetail
} from '@/app-shell/chrome/zoom-events'

import { useTranslate } from '@/i18n/use-translate'

// Unmount after fading so the fixed overlay cannot interfere with Radix layering, outside clicks or focus.
const DISPLAY_MS = 1500
const FADE_MS = 300

export function ZoomOverlay(): React.JSX.Element | null {
  const t = useTranslate()
  const [visible, setVisible] = useState(false)
  const [detail, setDetail] = useState<ZoomLevelChangedEventDetail | null>(null)
  const hideTimerRef = useRef<number | undefined>(undefined)
  const unmountTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    const onZoomLevelChanged = (e: Event): void => {
      const customEvent = e as CustomEvent<ZoomLevelChangedEventDetail>
      setDetail(customEvent.detail)
      setVisible(true)

      window.clearTimeout(hideTimerRef.current)
      window.clearTimeout(unmountTimerRef.current)

      hideTimerRef.current = window.setTimeout(() => {
        setVisible(false)
        // Release the fixed overlay after its CSS fade completes.
        unmountTimerRef.current = window.setTimeout(() => {
          setDetail(null)
        }, FADE_MS)
      }, DISPLAY_MS)
    }

    window.addEventListener(ZOOM_LEVEL_CHANGED_EVENT, onZoomLevelChanged)
    return () => {
      window.removeEventListener(ZOOM_LEVEL_CHANGED_EVENT, onZoomLevelChanged)
      window.clearTimeout(hideTimerRef.current)
      window.clearTimeout(unmountTimerRef.current)
    }
  }, [])

  if (!detail) {
    return null
  }

  const title =
    detail.type === 'ui'
      ? t('auto.components.ZoomOverlay.uiZoom', 'UI Zoom')
      : detail.type === 'editor'
        ? t('auto.components.ZoomOverlay.editorZoom', 'Editor Zoom')
        : detail.type === 'chat'
          ? t('auto.components.ZoomOverlay.chatZoom', 'Chat Zoom')
          : t('auto.components.ZoomOverlay.terminalZoom', 'Terminal Zoom')

  return (
    <div
      className={`pointer-events-none fixed inset-0 z-50 flex items-center justify-center transition-opacity duration-300 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <div
        className={`flex items-center gap-3 rounded-full border border-(--notice-border) bg-(--notice-surface) px-5 py-2.5 text-popover-foreground shadow-notice [--muted-foreground:var(--notice-muted-foreground)] transition-transform duration-300 ease-out ${
          visible ? 'scale-100 translate-y-0' : 'scale-95 translate-y-4'
        }`}
      >
        <Search className="size-4 text-muted-foreground" />
        <div className="flex items-baseline gap-2">
          <span className="text-xs font-medium text-muted-foreground">{title}</span>
          <span className="text-sm font-bold tabular-nums">{detail.percent}%</span>
        </div>
      </div>
    </div>
  )
}
