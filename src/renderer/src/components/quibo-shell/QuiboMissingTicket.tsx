import type React from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboDrawerTicket } from './use-quibo-drawer-ticket'

/** Why the drawer has no ticket to show. */
export function QuiboMissingTicket({ detail }: { detail: QuiboDrawerTicket }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="border-t border-border px-4 py-3 text-xs">
      {detail.missing === 'loading' ? (
        <DelayedLoadingStatus
          label={t('quibo.shell.drawer.loadingTicket', 'Loading the ticket…')}
        />
      ) : (
        <div role="status">
          <p className="font-medium">
            {detail.missing === 'unread'
              ? t('quibo.shell.drawer.unread', 'Could not read tickets from {{computers}}', {
                  computers: detail.unreadComputers.map(formatComputerName).join(', ')
                })
              : t('quibo.shell.drawer.gone', 'This ticket is no longer listed')}
          </p>
          <p className="mt-0.5 text-muted-foreground">
            {detail.missing === 'unread'
              ? t('quibo.shell.drawer.unreadHint', 'The ticket shows again once they can be read.')
              : t(
                  'quibo.shell.drawer.goneHint',
                  'The engine does not list it any more. It may have been removed or archived.'
                )}
          </p>
        </div>
      )}
    </div>
  )
}
