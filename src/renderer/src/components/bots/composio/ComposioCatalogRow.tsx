import React from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import { ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { botToolErrorMessage } from '../bot-tools-client'
import {
  COMPOSIO_PAGES,
  type ComposioApp,
  type ComposioConnection,
  type ComposioPendingConnect
} from '../../../../../shared/composio/composio-apps'
import { ComposioAppLogo } from './ComposioAppLogo'
import {
  addComposioTool,
  cancelComposioConnect,
  disconnectComposioApp,
  openComposioPage
} from './composio-client'
import { ComposioBrowserPicker } from './ComposioBrowserPicker'

function AppRow({
  slug,
  name,
  logo,
  line,
  children
}: {
  slug: string
  name: string
  logo?: string | null
  line: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <li className="flex min-h-13 items-center gap-3 border-b border-border py-2 last:border-b-0">
      <ComposioAppLogo slug={slug} logo={logo} size="md" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-foreground">{name}</span>
        <span className="block truncate text-xs text-muted-foreground">{line}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">{children}</span>
    </li>
  )
}

type CatalogRowProps = {
  bot: BotRef
  app: { slug: string; name: string; description?: string; signIn?: ComposioApp['signIn'] }
  logo?: string | null
  /** The bot has its Composio tool. */
  added: boolean
  connection: ComposioConnection | undefined
  pending: ComposioPendingConnect | undefined
}

/** One app's line and actions, from the bot's sign-in to it (if any) and a Connect under way. */
function appActions({ bot, app, added, connection, pending }: CatalogRowProps): {
  line: string
  actions: React.ReactNode
} {
  const run = (action: () => Promise<unknown>) =>
    void action().catch((error: unknown) => toast.error(botToolErrorMessage(error)))
  const connectLabel = translate('bots.composio.connectNamed', 'Connect {{app}}', { app: app.name })
  const browser = (
    <ComposioBrowserPicker
      bot={bot}
      app={app.slug}
      url={pending?.url}
      label={
        pending
          ? translate('bots.composio.openAgain', 'Open again')
          : connection
            ? translate('bots.composio.reconnect', 'Reconnect')
            : translate('bots.composio.connect', 'Connect')
      }
      ariaLabel={pending || connection ? undefined : connectLabel}
      size="xs"
    />
  )
  if (pending) {
    return {
      line: translate(
        'bots.composio.connecting',
        'Waiting for you to finish signing in, in your browser'
      ),
      actions: (
        <>
          {browser}
          <Button
            size="xs"
            variant="ghost"
            onClick={() => run(() => cancelComposioConnect(bot, app.slug))}
          >
            {translate('bots.composio.cancel', 'Cancel')}
          </Button>
        </>
      )
    }
  }
  if (connection) {
    const working = connection.status === 'active'
    return {
      line: working
        ? connection.label
          ? translate('bots.composio.connectedAs', 'Connected as {{label}}', {
              label: connection.label
            })
          : translate('bots.composio.connected', 'Connected')
        : connection.label
          ? translate('bots.composio.signInAgainAs', 'Needs you to sign in again · {{label}}', {
              label: connection.label
            })
          : translate('bots.composio.signInAgain', 'Needs you to sign in again'),
      actions: (
        <>
          {browser}
          {working ? (
            <Button
              size="xs"
              variant="ghost"
              aria-label={translate('bots.composio.disconnectNamed', 'Disconnect {{app}}', {
                app: app.name
              })}
              onClick={() => run(() => disconnectComposioApp(bot, connection.id))}
            >
              {translate('bots.composio.disconnect', 'Disconnect')}
            </Button>
          ) : null}
        </>
      )
    }
  }
  if (app.signIn === 'own') {
    return {
      line: translate('bots.composio.ownDeveloperApp', 'Needs your own {{app}} developer app', {
        app: app.name
      }),
      actions: (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => openComposioPage(COMPOSIO_PAGES.authConfigs)}
        >
          {translate('bots.composio.setUpInComposio', 'Set up in Composio')}
          <ExternalLink />
        </Button>
      )
    }
  }
  if (app.signIn === 'none') {
    // Nothing to sign in to: the bot can use it as soon as it has its Composio tool.
    return added
      ? {
          line: translate('bots.composio.readyNoSignIn', 'Ready · no sign-in needed'),
          actions: null
        }
      : {
          line: translate('bots.composio.noSignInNeeded', 'No sign-in needed'),
          actions: (
            <Button size="xs" variant="outline" onClick={() => run(() => addComposioTool(bot))}>
              {translate('bots.composio.addTool', 'Add')}
            </Button>
          )
        }
  }
  return {
    line:
      app.signIn === 'key'
        ? translate('bots.composio.apiKeyLine', '{{line}} · signs in with your API key', {
            line: app.description ?? app.name
          })
        : (app.description ?? ''),
    actions: <>{browser}</>
  }
}

export function CatalogRow(props: CatalogRowProps): React.JSX.Element {
  const { line, actions } = appActions(props)
  return (
    <AppRow slug={props.app.slug} name={props.app.name} logo={props.logo} line={line}>
      {actions}
    </AppRow>
  )
}
