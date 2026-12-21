import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function BotToolPasteDecision({
  onUse,
  onKeep
}: {
  onUse: () => void
  onKeep: () => void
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
        <Button type="button" size="sm" variant="secondary" onClick={onUse}>
          {t('settings.bots.tools.details.usePaste', 'Use this paste')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onKeep}>
          {t('settings.bots.tools.details.keepDetails', 'Keep my details')}
        </Button>
      </div>
    </div>
  )
}
