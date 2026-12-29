import { useEffect, useState, useCallback } from 'react'
import { Button } from '../../ui/button'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import { applyUIZoom } from '@/app-shell/chrome/ui-zoom'
import { subscribeTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import {
  UI_ZOOM_STEP as ZOOM_STEP,
  UI_ZOOM_MIN as ZOOM_MIN,
  UI_ZOOM_MAX as ZOOM_MAX,
  zoomLevelToPercent
} from '../../../../../shared/app-lifecycle/windows/ui-zoom-level'
import { useTranslate } from '@/i18n/use-translate'

type UIZoomControlProps = {
  /** A level the caller owns; without one the control drives the window's UI zoom. */
  level?: number
  onChange?: (level: number) => void
}

export function UIZoomControl({ level, onChange }: UIZoomControlProps): React.JSX.Element {
  const t = useTranslate()
  const [windowZoomLevel, setZoomLevel] = useState(() => window.api.ui.getZoomLevel())
  const zoomLevel = level ?? windowZoomLevel

  useEffect(() => {
    return subscribeTerminalZoom(() => {
      setZoomLevel(window.api.ui.getZoomLevel())
    })
  }, [])

  const applyZoom = useCallback(
    (next: number) => {
      const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, next))
      if (onChange) {
        onChange(clamped)
        return
      }
      applyUIZoom(clamped)
      setZoomLevel(clamped)
      window.api.ui.set({ uiZoomLevel: clamped })
    },
    [onChange]
  )

  const percent = zoomLevelToPercent(zoomLevel)

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="icon-sm"
        onClick={() => applyZoom(zoomLevel - ZOOM_STEP)}
        disabled={zoomLevel <= ZOOM_MIN}
        aria-label={t('settings.appearance.uiZoom.zoomOut', 'Zoom out')}
      >
        <Minus className="size-3" />
      </Button>
      <span className="w-14 text-center text-sm tabular-nums text-foreground">{percent}%</span>
      <Button
        variant="outline"
        size="icon-sm"
        onClick={() => applyZoom(zoomLevel + ZOOM_STEP)}
        disabled={zoomLevel >= ZOOM_MAX}
        aria-label={t('settings.appearance.uiZoom.zoomIn', 'Zoom in')}
      >
        <Plus className="size-3" />
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => applyZoom(0)}
        disabled={zoomLevel === 0}
        className="ml-1 gap-1.5"
      >
        <RotateCcw className="size-3" />
        {t('auto.components.settings.UIZoomControl.c2c64b24d0', 'Reset')}
      </Button>
    </div>
  )
}
