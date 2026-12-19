import type React from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { DeleteAccountDialog } from './DeleteAccountDialog'

export function DeleteAccountSection(): React.JSX.Element {
  const t = useTranslate()
  const [dialogOpen, setDialogOpen] = useState(false)

  return (
    <>
      <div data-settings-row="" className="flex items-center justify-between gap-4 py-3">
        <div className="min-w-0 space-y-1">
          <p className="text-sm">{t('settings.deleteAccount.title', 'Delete Quibo account')}</p>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.deleteAccount.description',
              'Permanently deletes your Quibo account and its cloud data.'
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => setDialogOpen(true)}
        >
          {t('settings.deleteAccount.triggerButton', 'Delete account…')}
        </Button>
      </div>
      <DeleteAccountDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </>
  )
}
