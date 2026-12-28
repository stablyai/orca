import { Laptop } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { ConnectorAvatar } from '@/components/ConnectorAvatar'
import type { ClientHostedBrowserRow } from '../../../../../../shared/browser/client-hosting/client-hosted-browser-rows'

/** The host has no guest for a page deliberately rendered on another desktop; show that placement rather than a failure.
 *  `teammate`: the page is in a teammate's workspace the owner is viewing, so it is on their computer. */
export function ClientHostedBrowserHostRowPane({
  row,
  teammate
}: {
  row: Pick<ClientHostedBrowserRow, 'url' | 'hostAbsent' | 'hostDeviceName'>
  teammate?: { name: string }
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-background px-6 text-center">
      <div className="flex max-w-sm flex-col items-center gap-2">
        {teammate ? (
          <ConnectorAvatar avatarUrl={null} name={teammate.name} className="size-5" />
        ) : (
          <Laptop className="size-5 text-muted-foreground" />
        )}
        <div className="text-sm font-medium text-foreground">
          {teammate
            ? t('browser.clientHosted.teammatePaneTitle', 'Open on {{name}}’s computer', {
                name: teammate.name
              })
            : row.hostAbsent
              ? t('browser.clientHosted.hostPaneOfflineTitle', 'That device is no longer connected')
              : row.hostDeviceName
                ? t('browser.clientHosted.hostPaneNamedTitle', 'Showing on {{device}}', {
                    device: row.hostDeviceName
                  })
                : t('browser.clientHosted.hostPaneTitle', 'Showing on another device')}
        </div>
        <div className="text-xs leading-5 text-muted-foreground">
          {teammate
            ? t(
                'browser.clientHosted.teammatePaneDescription',
                '{{name}}’s browser tabs show on their own computer.',
                { name: teammate.name.split(' ')[0] }
              )
            : row.hostAbsent
              ? t(
                  'browser.clientHosted.hostPaneOfflineDescription',
                  'This page stays listed so you can close it from here. It will come back when the device reconnects.'
                )
              : t(
                  'browser.clientHosted.hostPaneDescription',
                  'This page renders on the paired desktop that opened it.'
                )}
        </div>
        <div className="max-w-full truncate text-xs text-muted-foreground/80" title={row.url}>
          {row.url}
        </div>
      </div>
    </div>
  )
}
