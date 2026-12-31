import React from 'react'
import { Button } from '../../../ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** An inline apply/cancel row for a runtime change that needs a second look. */
export function RuntimeChangeConfirm({
  message,
  onApply,
  onCancel
}: {
  message: string
  onApply: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <p className="mr-auto text-xs text-muted-foreground">{message}</p>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
        {t('auto.components.settings.ProjectWindowsRuntimeSetting.cancel', 'Cancel')}
      </Button>
      <Button type="button" variant="default" size="sm" onClick={onApply}>
        {t(
          'auto.components.settings.ProjectWindowsRuntimeSetting.applyRuntimeChange',
          'Apply runtime change'
        )}
      </Button>
    </div>
  )
}
