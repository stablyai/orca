// @protected-copy scope=file
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function BotToolEditorFooter({
  ref,
  busy,
  canSubmit,
  editing,
  addCount,
  onCancel
}: {
  ref: React.Ref<HTMLDivElement>
  busy: boolean
  canSubmit: boolean
  /** Changes a saved server rather than adding one. */
  editing: boolean
  /** How many servers a paste adds; null outside such a paste. */
  addCount: number | null
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      ref={ref}
      className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border pt-3"
    >
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
        {t('settings.bots.tools.details.cancel', 'Cancel')}
      </Button>
      <Button type="submit" size="sm" disabled={!canSubmit}>
        {busy
          ? t('settings.bots.tools.details.saving', 'Saving…')
          : editing
            ? t('settings.bots.tools.details.save', 'Save changes')
            : addCount !== null
              ? t('settings.mcpServers.custom.addMany', 'Add {{count}} servers', {
                  count: addCount,
                  defaultValue_one: 'Add {{count}} server'
                })
              : t('settings.bots.tools.addButton', 'Add')}
      </Button>
    </div>
  )
}
