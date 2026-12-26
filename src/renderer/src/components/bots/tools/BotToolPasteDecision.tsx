// @protected-copy scope=file
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** Asks before a paste replaces details edited by hand. */
export function BotToolPasteDecision({
  onUsePaste,
  onKeepDetails
}: {
  onUsePaste: () => void
  onKeepDetails: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2 rounded-md border border-border p-3" role="status">
      <p className="text-sm">
        {t(
          'settings.bots.tools.details.pasteDecision',
          'You’ve edited the details. Applying this paste will replace those edits.'
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={onUsePaste}>
          {t('settings.bots.tools.details.usePaste', 'Use this paste')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onKeepDetails}>
          {t('settings.bots.tools.details.keepDetails', 'Keep my details')}
        </Button>
      </div>
    </div>
  )
}
