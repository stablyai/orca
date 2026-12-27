import { ListTree } from 'lucide-react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { EditorHeaderIconButton } from './EditorHeaderIconButton'

export function MarkdownTableOfContentsButton({
  shown,
  disabled,
  onToggle
}: {
  shown: boolean
  disabled: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.editor.EditorPanelHeader.5447c4f68f', 'Table of Contents')
  return (
    <TooltipProvider>
      <EditorHeaderIconButton
        label={label}
        tooltip={
          disabled
            ? t(
                'auto.components.editor.EditorPanelHeader.146cb5473c',
                'Table of Contents is available in rich or preview mode'
              )
            : label
        }
        icon={ListTree}
        onClick={onToggle}
        disabled={disabled}
        pressed={shown}
      />
    </TooltipProvider>
  )
}
