import { Maximize2, Minimize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

type PreviewFullscreenButtonProps = {
  isFullscreen: boolean
  onToggle: () => void
  dataTestAttr?: 'editor' | 'doc-preview'
}

export function PreviewFullscreenButton({
  isFullscreen,
  onToggle,
  dataTestAttr = 'editor'
}: PreviewFullscreenButtonProps): React.JSX.Element {
  const t = useTranslate()
  const label = isFullscreen
    ? t('editor.preview.exitFullscreen', 'Exit fullscreen')
    : t('editor.preview.fullscreen', 'Fullscreen')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={onToggle}
          aria-label={label}
          aria-pressed={isFullscreen}
          {...(dataTestAttr === 'doc-preview'
            ? { 'data-doc-preview-fullscreen-toggle': '' }
            : { 'data-editor-fullscreen-toggle': '' })}
        >
          {isFullscreen ? <Minimize2 /> : <Maximize2 />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
