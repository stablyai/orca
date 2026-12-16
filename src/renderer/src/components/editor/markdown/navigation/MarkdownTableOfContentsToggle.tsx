import { ListTree } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function MarkdownTableOfContentsToggle({
  open,
  disabled = false,
  onToggle
}: {
  open: boolean
  disabled?: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={`p-1 rounded hover:bg-accent hover:text-foreground transition-colors flex-shrink-0 disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground ${
              open && !disabled ? 'bg-accent text-foreground' : 'text-muted-foreground'
            }`}
            onClick={onToggle}
            disabled={disabled}
            aria-label={t(
              'auto.components.editor.EditorPanelHeader.5447c4f68f',
              'Table of Contents'
            )}
            aria-pressed={open}
          >
            <ListTree size={14} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {disabled
            ? t(
                'auto.components.editor.EditorPanelHeader.146cb5473c',
                'Table of Contents is available in rich or preview mode'
              )
            : t('auto.components.editor.EditorPanelHeader.5447c4f68f', 'Table of Contents')}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
