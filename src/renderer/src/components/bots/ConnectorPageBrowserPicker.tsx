// @protected-copy: used in security-surface setup dialogs
import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, Copy, ExternalLink, Globe, Monitor, Server } from 'lucide-react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import type { BrowserOpenResult } from '@/lib/browser/navigation/browser-link-destination'
import { cn } from '@/lib/class-names'
import { captureSettingsLeaveForWorkspaceTab } from '@/lib/settings-leave-for-workspace-tab'
import { openConnectorPageIn } from '@/lib/connector-page-browser-open'
import type { ConnectorBrowser } from '@/lib/connector-page-browser-policy'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'

export function ConnectorPageBrowserPicker({
  bot,
  url,
  getUrl,
  onChoose,
  service,
  label,
  choices,
  className,
  size = 'default',
  autoFocus,
  disabled,
  ariaLabel,
  onOpened,
  onBeforeOpen,
  onCopyLink
}: {
  bot: BotRef
  service: string
  label: string
  choices: readonly ConnectorBrowser[]
  className?: string
  size?: 'default' | 'sm' | 'xs'
  autoFocus?: boolean
  disabled?: boolean
  ariaLabel?: string
  onOpened?: (destination: ConnectorBrowser, localPage?: BrowserOpenResult) => void
  onBeforeOpen?: (
    destination: ConnectorBrowser,
    opening: Promise<boolean>,
    cancel: () => void
  ) => { beforeWorkspaceReveal: () => void } | void
  /** A last menu item that copies the page's link, to open it in another browser or device. */
  onCopyLink?: () => void
} & (
  | { url: string; getUrl?: never; onChoose?: never }
  | { url?: never; getUrl: () => Promise<string | null>; onChoose?: never }
  | { url?: never; getUrl?: never; onChoose: (destination: ConnectorBrowser) => void }
)): React.JSX.Element {
  const t = useTranslate()
  const launch = useRef<{ controller: AbortController; revealing: boolean } | null>(null)
  const [resolving, setResolving] = useState(false)
  const [menuHost, setMenuHost] = useState<string | null>(null)
  useLayoutEffect(() => {
    const invalidated = launch.current
    if (invalidated) {
      launch.current = null
      invalidated.controller.abort()
      setResolving(false)
    }
  }, [bot.hostId, bot.id, url])
  useLayoutEffect(
    () => () => {
      // Revealing a workspace can unmount Settings before the opener reports its result.
      if (!launch.current?.revealing) {
        launch.current?.controller.abort()
      }
      launch.current = null
    },
    []
  )

  const open = (destination: ConnectorBrowser): void => {
    if (onChoose) {
      onChoose(destination)
      return
    }
    if (getUrl && launch.current && !launch.current.controller.signal.aborted) {
      return
    }
    launch.current?.controller.abort()
    const controller = new AbortController()
    const request = { controller, revealing: false }
    launch.current = request
    if (getUrl) {
      setResolving(true)
    }
    const leaveSettingsForWorkspaceTab = captureSettingsLeaveForWorkspaceTab()
    let beforeWorkspaceReveal: (() => void) | undefined
    // Set up the caller's return handling before a browser can take focus.
    const opening = Promise.resolve()
      .then(async () => {
        if (controller.signal.aborted) {
          return false
        }
        let target: string | null | undefined
        try {
          target = getUrl ? await getUrl() : url
        } catch {
          return false
        }
        if (!target || controller.signal.aborted) {
          return false
        }
        let localPage: BrowserOpenResult | undefined
        const opened = await openConnectorPageIn(destination, bot, target, controller.signal, {
          onBeforeWorkspaceReveal: () => {
            request.revealing = true
            beforeWorkspaceReveal?.()
          },
          onOpenedInOrca: (page) => {
            localPage = page
          },
          leaveSettingsForWorkspaceTab
        })
        if (opened && !controller.signal.aborted) {
          onOpened?.(destination, localPage)
          return true
        }
        return false
      })
      .finally(() => {
        if (launch.current === request) {
          launch.current = null
          if (getUrl) {
            setResolving(false)
          }
        }
      })
    const lifecycle = onBeforeOpen?.(destination, opening, () => controller.abort())
    if (lifecycle) {
      beforeWorkspaceReveal = lifecycle.beforeWorkspaceReveal
    }
  }

  const primary = choices[0] ?? 'regular'
  const shown = isPairedWebClientWindow() ? [primary] : choices
  if (shown.length <= 1 && !onCopyLink) {
    return (
      <Button
        type="button"
        variant="outline"
        size={size}
        className={cn('w-full', className)}
        autoFocus={autoFocus}
        aria-label={ariaLabel}
        disabled={disabled || resolving}
        onClick={() => open(primary)}
      >
        {label}
        <ExternalLink />
      </Button>
    )
  }

  const openIn = t('bots.connectorBrowser.openIn', 'Open in…')
  const readHostLabel = () => selectExecutionHostDisplayLabel(useAppStore.getState(), bot.hostId)
  const host = menuHost ?? (primary === 'paired' ? readHostLabel() : null) ?? bot.hostId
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
    <DropdownMenu
      modal={false}
      onOpenChange={(open) => {
        if (open && shown.includes('paired')) {
          setMenuHost(readHostLabel())
        }
      }}
    >
      <ButtonGroup className={cn('w-full', className)}>
        <Button
          type="button"
          variant="outline"
          size={size}
          className="min-w-0 flex-1 whitespace-normal"
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          disabled={disabled || resolving}
          title={options[primary].label}
          onClick={() => open(primary)}
        >
          {label}
          <ExternalLink />
        </Button>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size={size === 'default' ? 'icon' : size === 'sm' ? 'icon-sm' : 'icon-xs'}
            className={cn(size === 'default' && 'w-10')}
            disabled={disabled || resolving}
            aria-label={openIn}
            title={openIn}
          >
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
      </ButtonGroup>
      <DropdownMenuContent
        align="end"
        surface="security"
        className="w-[min(28.875rem,calc(100vw-5.125rem))]"
      >
        {shown.map((destination) => {
          const { label: browserLabel, description, Icon } = options[destination]
          return (
            <DropdownMenuItem key={destination} onSelect={() => open(destination)}>
              <Icon />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block font-medium">{browserLabel}</span>
                <span className="block text-xs text-muted-foreground">{description}</span>
              </span>
            </DropdownMenuItem>
          )
        })}
        {onCopyLink ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onCopyLink}>
              <Copy />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block font-medium">
                  {t('bots.connectorBrowser.copyLink', 'Copy link')}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {t(
                    'bots.connectorBrowser.copyLinkDetail',
                    'Open it in another browser or on another device.'
                  )}
                </span>
              </span>
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
