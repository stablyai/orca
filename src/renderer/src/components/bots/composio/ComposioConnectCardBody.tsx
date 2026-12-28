import { ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import {
  COMPOSIO_PAGES,
  type ComposioAppSignIn
} from '../../../../../shared/composio/composio-apps'
import { botToolErrorMessage } from '../tools/bot-tools-client'
import { cancelComposioConnect, openComposioPage } from './composio-client'
import { ComposioBrowserPicker } from './ComposioBrowserPicker'

export function ComposioConnectCardBody({
  bot,
  app,
  connected,
  pending,
  keyMissing,
  busy,
  error,
  signIn,
  onConnect
}: {
  bot: BotRef
  app: { slug: string; name: string }
  connected: boolean
  pending: { url: string } | undefined
  keyMissing: boolean
  busy: boolean
  error: string | null
  signIn: ComposioAppSignIn | null
  onConnect: () => Promise<string | null>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="mt-0.5 text-sm font-medium text-foreground">
        {t('bots.composio.card.connectTitle', 'Connect {{app}}', { app: app.name })}
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {pending
          ? t('bots.composio.connecting', 'Waiting for you to finish signing in, in your browser')
          : signIn === 'key'
            ? t(
                'bots.composio.card.connectKeyNote',
                'Opens Composio to enter your {{app}} API key. Composio keeps it, not Orca.',
                { app: app.name }
              )
            : t(
                'bots.composio.card.connectNote',
                'Opens {{app}}’s sign-in from Composio in your browser. Composio keeps this sign-in, not Orca.',
                { app: app.name }
              )}
      </p>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {connected ? null : keyMissing && !pending ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {t('bots.composio.card.keyFirst', 'Add your Composio key first.')}
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <ComposioBrowserPicker
            bot={bot}
            app={app.slug}
            url={pending?.url}
            getUrl={onConnect}
            size="xs"
            className="w-auto"
            disabled={busy && !pending}
            label={
              pending
                ? t('bots.composio.openAgain', 'Open again')
                : t('bots.composio.card.connect', 'Connect {{app}}', { app: app.name })
            }
          />
          {pending ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void cancelComposioConnect(bot, app.slug).catch((caught: unknown) =>
                  toast.error(botToolErrorMessage(caught))
                )
              }
            >
              {t('bots.composio.cancel', 'Cancel')}
            </Button>
          ) : error ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => openComposioPage(COMPOSIO_PAGES.authConfigs)}
            >
              {t('bots.composio.setUpSteps.openAuthConfigs', 'Open Auth Configs')}
              <ExternalLink />
            </Button>
          ) : null}
        </div>
      )}
    </>
  )
}
