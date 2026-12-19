import { ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { ARTIFACT_ZOOM_MAX, ARTIFACT_ZOOM_MIN, stepArtifactZoom } from './artifact-zoom'

export function ArtifactZoomControls({
  zoom,
  onZoomChange,
  max = ARTIFACT_ZOOM_MAX,
  size = 'icon-sm'
}: {
  zoom: number
  onZoomChange: (zoom: number) => void
  /** Highest reachable zoom; defaults to the full range. */
  max?: number
  size?: 'icon-xs' | 'icon-sm'
}): React.JSX.Element {
  const t = useTranslate()
  const zoomOutLabel = t('auto.components.artifacts.ArtifactZoomControls.zoomOut', 'Zoom out')
  const zoomInLabel = t('auto.components.artifacts.ArtifactZoomControls.zoomIn', 'Zoom in')
  const resetLabel = t('auto.components.artifacts.ArtifactZoomControls.reset', 'Reset zoom')
  return (
    <div
      role="group"
      aria-label={t('auto.components.artifacts.ArtifactZoomControls.group', 'Zoom')}
      className="flex shrink-0 items-center"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-muted"
            size={size}
            aria-label={zoomOutLabel}
            disabled={zoom <= ARTIFACT_ZOOM_MIN}
            onClick={() => onZoomChange(stepArtifactZoom(zoom, -1))}
          >
            <ZoomOut />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {zoomOutLabel}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-muted"
            size="xs"
            aria-label={resetLabel}
            disabled={zoom === 1}
            onClick={() => onZoomChange(1)}
          >
            <span className="min-w-9 tabular-nums">{`${Math.round(zoom * 100)}%`}</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {resetLabel}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-muted"
            size={size}
            aria-label={zoomInLabel}
            disabled={zoom >= max - 0.001}
            onClick={() => onZoomChange(stepArtifactZoom(zoom, 1, max))}
          >
            <ZoomIn />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {zoomInLabel}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
