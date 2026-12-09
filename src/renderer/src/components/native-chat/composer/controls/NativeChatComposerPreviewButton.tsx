import { Eye } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function NativeChatComposerPreviewButton({
  active,
  onToggle
}: {
  active: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.composer.previewMarkdown', 'Preview Markdown')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={active ? 'secondary' : 'ghost'}
          size="icon-sm"
          aria-label={label}
          aria-pressed={active}
          className="pointer-coarse:size-11"
          onClick={onToggle}
        >
          <Eye className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {active ? t('components.native-chat.composer.editDraft', 'Edit draft') : label}
      </TooltipContent>
    </Tooltip>
  )
}
