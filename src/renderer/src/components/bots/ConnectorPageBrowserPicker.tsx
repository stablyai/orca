// @protected-copy: used in security-surface setup dialogs
import { useEffect, useRef } from 'react'
import { ChevronDown, ExternalLink, Globe, Monitor, Server } from 'lucide-react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import type { BrowserOpenResult } from '@/lib/browser/navigation/browser-link-destination'
import { openConnectorPageIn } from '@/lib/connector-page-browser-open'
import type { ConnectorBrowser } from '@/lib/connector-page-browser-policy'
import { useBotComputerLabel } from './use-bot-host-label'

export function ConnectorPageBrowserPicker({
  bot,
  url,
  service,
  label,
  choices,
  onOpened,
  onBeforeOpen
}: {
  bot: BotRef
  url: string
  service: string
  label: string
  choices: readonly ConnectorBrowser[]
  onOpened?: (destination: ConnectorBrowser, localPage?: BrowserOpenResult) => void
  onBeforeOpen?: (
    destination: ConnectorBrowser,
    opening: Promise<boolean>,
    cancel: () => void
  ) => { beforeWorkspaceReveal: () => void } | void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useBotComputerLabel(bot.hostId) ?? bot.hostId
  const launch = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      launch.current?.abort()
    },
    [bot.hostId, bot.id, url]
  )

  const open = (destination: ConnectorBrowser): void => {
    launch.current?.abort()
    const request = new AbortController()
    launch.current = request
    let beforeWorkspaceReveal: (() => void) | undefined
    // Set up the caller's return handling before a browser can take focus.
    const opening = Promise.resolve().then(async () => {
      let localPage: BrowserOpenResult | undefined
      const opened = await openConnectorPageIn(destination, bot, url, request.signal, {
        onBeforeWorkspaceReveal: beforeWorkspaceReveal,
        onOpenedInOrca: (page) => {
          localPage = page
        }
      })
      if (opened && !request.signal.aborted) {
        onOpened?.(destination, localPage)
        return true
      }
      return false
    })
    const lifecycle = onBeforeOpen?.(destination, opening, () => request.abort())
    if (lifecycle) {
      beforeWorkspaceReveal = lifecycle.beforeWorkspaceReveal
    }
  }

  const primary = choices[0] ?? 'regular'
  if (isPairedWebClientWindow() || choices.length <= 1) {
    return (
      <Button type="button" variant="outline" className="w-full" onClick={() => open(primary)}>
        {label}
        <ExternalLink />
      </Button>
    )
  }

  const openIn = t('bots.connectorBrowser.openIn', 'Open in…')
  const options = {
    regular: {
      label: t('bots.connectorBrowser.regularBrowser', 'Regular browser on this computer'),
      description: t(
        'bots.connectorBrowser.regularSignIn',
        '{{service}} sign-in in your regular browser.',
        {
          service
        }
      ),
      Icon: Globe
    },
    local: {
      label: t('bots.connectorBrowser.localOrcaBrowser', 'Orca browser on this computer'),
      description: t(
        'bots.connectorBrowser.localOrcaSignIn',
        '{{service}} sign-in in Orca on this computer.',
        {
          service
        }
      ),
      Icon: Monitor
    },
    paired: {
      label: t('bots.connectorBrowser.pairedOrcaBrowser', 'Orca browser on {{host}}', { host }),
      description: t(
        'bots.connectorBrowser.pairedOrcaSignIn',
        '{{service}} sign-in in Orca for {{host}}.',
        {
          service,
          host
        }
      ),
      Icon: Server
    }
  }
  return (
    <DropdownMenu modal={false}>
      <div className="flex w-full items-stretch rounded-md border border-border bg-background shadow-xs dark:border-input dark:bg-input/30">
        <Button
          type="button"
          variant="menu-launch"
          className="justify-center whitespace-normal focus-visible:z-10"
          title={options[primary].label}
          onClick={() => open(primary)}
        >
          {label}
          <ExternalLink />
        </Button>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="menu-segment"
            size="icon"
            className="w-10 focus-visible:z-10"
            aria-label={openIn}
            title={openIn}
          >
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
      </div>
      <DropdownMenuContent
        align="end"
        surface="security"
        className="w-[min(28.875rem,calc(100vw-5.125rem))]"
      >
        {choices.map((destination) => {
          const { label: browserLabel, description, Icon } = options[destination]
          return (
            <DropdownMenuItem key={destination} onSelect={() => open(destination)}>
              <Icon />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block font-medium">{browserLabel}</span>
                <span className="block text-xs text-muted-foreground">{description}</span>
              </span>
              {destination === primary && (
                <span className="text-2xs text-muted-foreground">
                  {t('bots.connectorBrowser.defaultBrowser', 'Default')}
                </span>
              )}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
