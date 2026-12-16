import { Fragment } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { BotLarkApp } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import { BotConnectorSection } from '../bot-connector-people'
import { larkAppSettingsUrl } from './lark-setup-step'

export function LarkConnectionInformation({
  app,
  live,
  busy,
  refresh
}: {
  app: BotLarkApp
  live?: ConnectorLarkAppStatus | null
  busy: boolean
  refresh: () => void
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const appUrl = larkAppSettingsUrl(app.region, app.appId)
  const appName = live?.botName || app.botName
  const owner = live?.ownerName || app.ownerName || live?.ownerOpenId || app.ownerOpenId
  const received = live?.lastInboundMessageAt
  const appLink = new URL(
    '/client/bot/open',
    app.region === 'feishu' ? 'https://applink.feishu.cn' : 'https://applink.larksuite.com'
  )
  appLink.searchParams.set('appId', app.appId)
  const rows = [
    {
      label: t('bots.lark.connection.appInfoId', 'App ID'),
      value: (
        <Button variant="link" size="inlineText" onClick={() => openAppHttpLink(appUrl)}>
          {app.appId}
        </Button>
      )
    },
    {
      label: t('bots.lark.connection.appInfoName', 'App name'),
      value: appName && (
        <Button variant="link" size="inlineText" onClick={() => openAppHttpLink(appLink.href)}>
          {appName}
        </Button>
      )
    },
    { label: t('bots.lark.connection.appInfoOwner', 'Owner'), value: owner },
    {
      label: t('bots.lark.connection.appInfoLastReceived', 'Last received'),
      value:
        received === undefined
          ? undefined
          : new Date(received).toLocaleString(locale, {
              dateStyle: 'short',
              timeStyle: 'short'
            })
    }
  ]
  return (
    <BotConnectorSection
      title={t('bots.lark.connection.appInfo', 'App information')}
      action={
        <Button size="xs" variant="ghost" disabled={busy} onClick={refresh}>
          {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
          {t('bots.lark.connection.appInfoRefresh', 'Refresh')}
        </Button>
      }
    >
      <dl className="mb-3 grid grid-cols-[minmax(0,min(6.25rem,40%))_minmax(0,1fr)] gap-x-3.5 gap-y-1.5 text-xs leading-5">
        {rows.map(({ label, value }) => (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 wrap-anywhere">{value ?? '—'}</dd>
          </Fragment>
        ))}
      </dl>
    </BotConnectorSection>
  )
}
