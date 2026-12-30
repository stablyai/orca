import { useId } from 'react'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationDraft } from './AutomationEditorDialog'

type AutomationKeepWorkersOpenFieldProps = {
  draft: Pick<AutomationDraft, 'keepWorkersOpen'>
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}

export function AutomationKeepWorkersOpenField({
  draft,
  onDraftChange
}: AutomationKeepWorkersOpenFieldProps): React.JSX.Element {
  const t = useTranslate()
  const switchId = useId()
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={switchId} className="text-sm">
          {t('automations.keepWorkersOpen.label', 'Keep workers open')}
        </label>
        <p className="text-xs text-muted-foreground">
          {t(
            'automations.keepWorkersOpen.help',
            'Workers created by this automation stay open after they finish instead of closing automatically.'
          )}
        </p>
      </div>
      <Switch
        id={switchId}
        checked={draft.keepWorkersOpen === true}
        onCheckedChange={(keepWorkersOpen) =>
          onDraftChange((current) => ({ ...current, keepWorkersOpen }))
        }
      />
    </div>
  )
}
