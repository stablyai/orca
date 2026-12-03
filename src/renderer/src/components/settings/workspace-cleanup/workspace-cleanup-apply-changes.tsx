import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'

export function WorkspaceCleanupApplyChanges({
  dirty,
  checking,
  saving,
  onApply,
  onReset
}: {
  dirty: boolean
  checking: boolean
  saving: boolean
  onApply: () => void
  onReset: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!dirty) {
    return null
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-4 py-3">
      <p className="text-sm text-muted-foreground" role="status">
        {t(
          'components.settings.workspaceCleanup.draft.unsaved',
          'Changes have not been applied. Rules keep their saved values until you apply them.'
        )}
      </p>
      <div className="ml-auto flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onReset} disabled={saving}>
          {t('components.settings.workspaceCleanup.draft.reset', 'Reset changes')}
        </Button>
        <Button size="sm" className="w-48" disabled={checking || saving} onClick={onApply}>
          {checking || saving ? (
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          ) : null}
          {saving
            ? t('components.settings.workspaceCleanup.draft.saving', 'Saving…')
            : checking
              ? t('components.settings.workspaceCleanup.draft.checking', 'Checking matches…')
              : t('components.settings.workspaceCleanup.draft.apply', 'Apply changes')}
        </Button>
      </div>
    </div>
  )
}
