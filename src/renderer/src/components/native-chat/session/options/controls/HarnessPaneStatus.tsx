import { useTranslate } from '@/i18n/use-translate'

/** Another agent's pane while its models load. */
export function HarnessPaneStatus(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status" className="flex h-9 items-center px-2.5 text-xs text-muted-foreground">
      {t('agentPicker.catalogLoading', 'Loading models…')}
    </div>
  )
}
