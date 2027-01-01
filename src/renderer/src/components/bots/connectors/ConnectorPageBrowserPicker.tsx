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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import type { BrowserOpenResult } from '@/lib/browser/navigation/browser-link-destination'
import { cn } from '@/lib/class-names'
import { openConnectorPageIn } from '@/lib/bots/connectors/connector-page-browser-open'
import type { ConnectorBrowser } from '@/lib/bots/connectors/connector-page-browser-policy'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'

// A paired web window has no other browser to offer.
function shownConnectorBrowsers(choices: readonly ConnectorBrowser[]): readonly ConnectorBrowser[] {
  return isPairedWebClientWindow() ? [choices[0] ?? 'regular'] : choices
}

function readHostLabel(bot: BotRef | null): string {
  return bot
    ? (selectExecutionHostDisplayLabel(useAppStore.getState(), bot.hostId) ?? bot.hostId)
    : ''
}

function connectorBrowserOptions(t: Translate, service: string, host: string) {
  return {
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
}

type ConnectorBrowserMenuProps = {
  bot: BotRef | null
  service: string
  choices: readonly ConnectorBrowser[]
  onChoose: (destination: ConnectorBrowser) => void
}

function ConnectorBrowserMenuItems({
  bot,
  service,
  choices,
  onChoose
}: ConnectorBrowserMenuProps): React.JSX.Element {
  const t = useTranslate()
  const [host] = useState(() => (choices.includes('paired') ? readHostLabel(bot) : ''))
  const options = connectorBrowserOptions(t, service, host)
  return (
    <>
      {choices.map((destination) => {
        const { label, description, Icon } = options[destination]
        return (
          <DropdownMenuItem key={destination} onSelect={() => onChoose(destination)}>
            <Icon />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block font-medium">{label}</span>
              <span className="block text-xs text-muted-foreground">{description}</span>
            </span>
          </DropdownMenuItem>
        )
      })}
    </>
  )
}

/** The picker as an entry of a menu: a submenu of the browsers, or a plain item when there is one. */
export function ConnectorPageBrowserMenuEntry({
  icon,
  label,
  choices,
  onChoose,
  ...props
}: ConnectorBrowserMenuProps & { icon: React.ReactNode; label: string }): React.JSX.Element {
  const shown = shownConnectorBrowsers(choices)
  if (shown.length <= 1) {
    return (
      <DropdownMenuItem onSelect={() => onChoose(shown[0] ?? 'regular')}>
        {icon}
        {label}
      </DropdownMenuItem>
    )
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-w-[min(28.875rem,calc(100vw-5.125rem))]">
        <ConnectorBrowserMenuItems {...props} choices={shown} onChoose={onChoose} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

function CopyLinkMenuItem({
  detail,
  onSelect
}: {
  detail?: string
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <Copy />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-medium">
          {t('bots.connectorBrowser.copyLink', 'Copy link')}
        </span>
        <span className="block text-xs text-muted-foreground">
          {detail ??
            t(
              'bots.connectorBrowser.copyLinkDetail',
              'Open it in another browser or on another device.'
            )}
        </span>
      </span>
    </DropdownMenuItem>
  )
}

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
  variant = 'outline',
  autoFocus,
  disabled,
  ariaLabel,
  onOpened,
  keepViewForForeignHome,
  onBeforeOpen,
  onCopyLink,
  copyLinkDetail,
  focusAfterChoice
}: {
  /** Null for a page that belongs to this computer and no bot. */
  bot: BotRef | null
  service: string
  label: React.ReactNode
  choices: readonly ConnectorBrowser[]
  className?: string
  size?: 'default' | 'sm' | 'xs'
  variant?: 'outline' | 'default' | 'ghost'
  autoFocus?: boolean
  disabled?: boolean
  ariaLabel?: string
  onOpened?: (destination: ConnectorBrowser, localPage?: BrowserOpenResult) => void
  keepViewForForeignHome?: boolean
  onBeforeOpen?: (
    destination: ConnectorBrowser,
    opening: Promise<boolean>,
    cancel: () => void
  ) => { beforeWorkspaceReveal: () => void } | void
  /** A last menu item that copies the page's link, to open it in another browser or device. */
  onCopyLink?: () => void
  /** What the copy item says for a link that only works on this computer. */
  copyLinkDetail?: string
  /** Takes focus once a menu item has run, instead of the menu's arrow. */
  focusAfterChoice?: () => void
} & (
  | { url: string; getUrl?: never; onChoose?: never }
  | { url?: never; getUrl: () => Promise<string | null>; onChoose?: never }
  | { url?: never; getUrl?: never; onChoose: (destination: ConnectorBrowser) => void }
)): React.JSX.Element {
  const t = useTranslate()
  const launch = useRef<{ controller: AbortController; revealing: boolean } | null>(null)
  const [resolving, setResolving] = useState(false)
  const chose = useRef(false)
  useLayoutEffect(() => {
    const invalidated = launch.current
    if (invalidated) {
      launch.current = null
      invalidated.controller.abort()
      setResolving(false)
    }
  }, [bot?.hostId, bot?.id, url])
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
          keepViewForForeignHome,
          onBeforeWorkspaceReveal: () => {
            request.revealing = true
            beforeWorkspaceReveal?.()
          },
          onOpenedInOrca: (page) => {
            localPage = page
          }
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
  const shown = shownConnectorBrowsers(choices)
  if (shown.length <= 1 && !onCopyLink) {
    return (
      <Button
        type="button"
        variant={variant}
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
  const primaryHost = primary === 'paired' ? readHostLabel(bot) : ''
  const primaryLabel = connectorBrowserOptions(t, service, primaryHost)[primary].label
  return (
    <DropdownMenu modal={false}>
      <ButtonGroup className={cn('w-full', className)}>
        <Button
          type="button"
          variant={variant}
          size={size}
          className="min-w-0 flex-1 whitespace-normal"
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          disabled={disabled || resolving}
          title={primaryLabel}
          onClick={() => open(primary)}
        >
          {label}
          <ExternalLink />
        </Button>
        {variant === 'default' ? (
          <span
            aria-hidden
            className={cn('w-px bg-primary', (disabled || resolving) && 'opacity-50')}
          >
            <span className="block h-full bg-primary-foreground/20" />
          </span>
        ) : null}
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={variant}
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
        onCloseAutoFocus={(event) => {
          if (chose.current && focusAfterChoice) {
            event.preventDefault()
            focusAfterChoice()
          }
          chose.current = false
        }}
      >
        <ConnectorBrowserMenuItems
          bot={bot}
          service={service}
          choices={shown}
          onChoose={(destination) => {
            chose.current = true
            open(destination)
          }}
        />
        {onCopyLink ? (
          <>
            <DropdownMenuSeparator />
            <CopyLinkMenuItem
              detail={copyLinkDetail}
              onSelect={() => {
                chose.current = true
                onCopyLink()
              }}
            />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
