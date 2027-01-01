import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useResetUndo } from '@/components/settings/form-controls/reset-undo'

export function SourceControlPromptTemplateReset({
  template,
  defaultTemplate,
  onChange
}: {
  template: string
  defaultTemplate: string
  onChange: (template: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const atDefault = template === defaultTemplate
  const offerUndo = useResetUndo({
    label: t(
      'auto.components.right.sidebar.SourceControlAgentActionDialogForm.f4f3c9ca4a',
      'Prompt template'
    ),
    atDefault
  })
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      disabled={atDefault}
      onClick={() => {
        onChange(defaultTemplate)
        offerUndo(() => onChange(template))
      }}
    >
      <RotateCcw className="size-3.5" />
      {t('auto.components.right.sidebar.SourceControlAgentActionDialogForm.7ec6abbf2a', 'Reset')}
    </Button>
  )
}
