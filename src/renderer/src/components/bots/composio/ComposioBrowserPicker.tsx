import type { ComponentProps } from 'react'
import { toast } from 'sonner'
import { connectorBrowserChoices } from '@/lib/connector-page-browser-policy'
import { ConnectorPageBrowserPicker } from '../ConnectorPageBrowserPicker'
import { botToolErrorMessage } from '../bot-tools-client'
import { isGoogleBackedComposioApp, prepareComposioAppConnect } from './composio-client'

export function ComposioBrowserPicker({
  bot,
  app,
  url,
  getUrl,
  ...button
}: Pick<
  ComponentProps<typeof ConnectorPageBrowserPicker>,
  'bot' | 'label' | 'size' | 'disabled' | 'ariaLabel' | 'className' | 'onOpened'
> & {
  app: string
  url?: string
  getUrl?: () => Promise<string | null>
}): React.JSX.Element {
  return (
    <ConnectorPageBrowserPicker
      bot={bot}
      service="Composio"
      choices={connectorBrowserChoices('cloud', {
        hostId: bot.hostId,
        googleBacked: isGoogleBackedComposioApp(app)
      })}
      getUrl={async () => {
        if (url) {
          return url
        }
        try {
          return await (getUrl ? getUrl() : prepareComposioAppConnect(bot, app))
        } catch (error) {
          toast.error(botToolErrorMessage(error))
          return null
        }
      }}
      {...button}
    />
  )
}
