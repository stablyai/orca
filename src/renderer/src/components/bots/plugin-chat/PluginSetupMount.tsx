import React, { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { ConnectorSetupLoadingDialog } from '../connectors/ConnectorSetupLoadingDialog'
import { pluginSetup } from './plugin-setup-request'

const BotPluginSetupDialog = lazyWithRetry(() =>
  import('./BotPluginSetupDialog').then((m) => ({ default: m.BotPluginSetupDialog }))
)

export function PluginSetupMount(): React.JSX.Element | null {
  const t = useTranslate()
  const current = pluginSetup.useRequest()
  if (!current) {
    return null
  }
  const { key, ...request } = current
  const close = (): void => pluginSetup.close(key)
  const title = t('bots.lark.setup.connectBotTitle', 'Connect {{name}} to {{service}}', {
    name: request.bot.name,
    service: request.app.name
  })
  return (
    <Suspense fallback={<ConnectorSetupLoadingDialog title={title} onCancel={close} />}>
      <BotPluginSetupDialog key={key} {...request} title={title} onClose={close} />
    </Suspense>
  )
}
