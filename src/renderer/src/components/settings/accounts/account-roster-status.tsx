import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

export function AccountRosterStatus({ model }: { model: AccountsPaneSectionModel }) {
  const t = useTranslate()
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 py-3 text-settings-detail text-muted-foreground"
    >
      {model.rosterFailed ? (
        <>
          {t(
            'auto.components.settings.AccountsPane.loadAccountsFailed',
            'Could not load provider accounts.'
          )}
          <Button size="xs" variant="outline" onClick={model.reloadRoster}>
            {t('accounts.directory.retry', 'Retry')}
          </Button>
        </>
      ) : (
        t('accounts.directory.loading', 'Loading accounts…')
      )}
    </div>
  )
}
