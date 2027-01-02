import { useState, type ComponentProps } from 'react'
import { toast } from 'sonner'
import type { BotRef } from '@/lib/bot-hosts'
import { connectorBrowserChoices } from '@/lib/bots/connectors/connector-page-browser-policy'
import { ConnectorPageBrowserPicker } from '../connectors/ConnectorPageBrowserPicker'
import { botToolErrorMessage } from '../tools/bot-tools-client'
import { isGoogleBackedComposioApp, prepareComposioAppConnect } from './composio-client'

export function ComposioBrowserPicker({
  bot,
  app,
  url,
  getUrl,
  ...button
}: Pick<
  ComponentProps<typeof ConnectorPageBrowserPicker>,
  'label' | 'size' | 'variant' | 'disabled' | 'ariaLabel' | 'className' | 'onOpened'
> & {
  bot: BotRef
  app: string
  url?: string
  getUrl?: () => Promise<string | null>
}): React.JSX.Element {
  const [preparing, setPreparing] = useState(false)
  const source =
    url && !preparing
      ? { url }
      : {
          getUrl: () =>
            (getUrl ? getUrl() : prepareComposioAppConnect(bot, app)).catch((error: unknown) => {
              toast.error(botToolErrorMessage(error))
              return null
            })
        }
  return (
    <ConnectorPageBrowserPicker
      bot={bot}
      service="Composio"
      choices={connectorBrowserChoices('cloud', {
        hostId: bot.hostId,
        googleBacked: isGoogleBackedComposioApp(app)
      })}
      onBeforeOpen={(_destination, opening) => {
        if (!source.url) {
          // Publishing the pending URL can rerender the picker before this launch settles.
          setPreparing(true)
          const finish = () => setPreparing(false)
          void opening.then(finish, finish)
        }
      }}
      {...source}
      {...button}
    />
  )
}
