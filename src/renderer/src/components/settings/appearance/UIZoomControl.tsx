import { useEffect, useState, useCallback } from 'react'
import { Button } from '../../ui/button'
import { ResetWithUndoButton } from '../../reset-with-undo/ResetWithUndoButton'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import { applyUIZoom } from '@/app-shell/chrome/ui-zoom'
import {
  UI_ZOOM_STEP as ZOOM_STEP,
  UI_ZOOM_MIN as ZOOM_MIN,
  UI_ZOOM_MAX as ZOOM_MAX,
  zoomLevelToPercent
} from '../../../../../shared/app-lifecycle/windows/ui-zoom-level'
import { useTranslate } from '@/i18n/use-translate'

export function UIZoomControl(): React.JSX.Element {
  const t = useTranslate()
  const [zoomLevel, setZoomLevel] = useState(() => window.api.ui.getZoomLevel())

  useEffect(() => {
    return window.api.ui.onTerminalZoom(() => {
      setZoomLevel(window.api.ui.getZoomLevel())
    })
  }, [])

  const applyZoom = useCallback((level: number) => {
    const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, level))
    applyUIZoom(clamped)
    setZoomLevel(clamped)
    window.api.ui.set({ uiZoomLevel: clamped })
  }, [])

  const percent = zoomLevelToPercent(zoomLevel)

  return (
    <div className="flex items-center gap-2">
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
      <ResetWithUndoButton
        variant="outline"
        size="sm"
        resetKey="ui-zoom"
        undoLabel={t('auto.components.settings.AppearancePane.173edfb768', 'UI zoom')}
        onReset={() => {
          const previous = zoomLevel
          applyZoom(0)
          return () => applyZoom(previous)
        }}
        disabled={zoomLevel === 0}
        className="ml-1 gap-1.5"
      >
        <RotateCcw className="size-3" />
        {t('auto.components.settings.UIZoomControl.c2c64b24d0', 'Reset')}
      </ResetWithUndoButton>
    </div>
  )
}
