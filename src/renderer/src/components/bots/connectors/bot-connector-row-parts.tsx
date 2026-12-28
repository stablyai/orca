// The pieces a connector row's header is made of, shared by the row in a list and its own page.
import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  CircleStop,
  Ellipsis,
  ExternalLink,
  LoaderCircle,
  Plus,
  RefreshCw,
  Unplug,
  UserRoundCheck
} from 'lucide-react'
import type { IntegrationCardStatusTone } from '@/components/integrations/presentation/integration-card-shell'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { ConnectorPageBrowserMenuEntry } from './ConnectorPageBrowserPicker'
import { botConnectorTitleSeparator, type BotConnectorTitle } from './bot-connector-titles'

/** A connector's one next step when it needs the owner, shown in place of its status. */
export type BotConnectorFix = {
  label: string
  onClick: () => void
  disabled?: boolean
  /** Under way: the button does nothing but stays focusable. */
  busy?: boolean
  /** Also opens the row, when the fix continues in its panel. */
  opensRow?: boolean
  /** Shown only on the Connectors list row, while its inline form is open on the page. */
  listOnly?: boolean
}

/** `warning`: works, but something the owner fixes outside Orca keeps part of it from working. */
export type BotConnectorStatusTone = IntegrationCardStatusTone | 'warning'

/** A row's status; `listOnly` when its open page says it in full in its body instead. */
export type BotConnectorStatus = { label: string; tone: BotConnectorStatusTone; listOnly?: boolean }

export const STATUS_DOT_CLASSES: Record<BotConnectorStatusTone, string> = {
  connected: 'size-1.5 shrink-0 rounded-full bg-status-success',
  attention: 'size-1.5 shrink-0 rounded-full bg-status-warning',
  neutral: 'size-1.5 shrink-0 rounded-full bg-muted-foreground',
  warning: 'size-1.5 shrink-0 rounded-full bg-status-warning'
}

export function ConnectorStatus(props: {
  label: string
  tone: BotConnectorStatusTone
  checking: boolean
}): React.JSX.Element {
  if (props.checking) {
    return <LoaderCircle className="size-4 shrink-0 animate-spin text-muted-foreground" />
  }
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
      <span className={STATUS_DOT_CLASSES[props.tone]} aria-hidden />
      {props.label}
    </span>
  )
}

/** A row's ⋯ menu: adding access first, then the connector's own page, Remove (or Disconnect) last. */
export type BotConnectorActions = {
  /** Extra connector-specific actions placed at the top of the menu. */
  extra?:
    | readonly {
        key: string
        label: string
        icon: React.ReactNode
        onClick: () => void
        disabled?: boolean
      }[]
    | null
  /** Which of the owner's accounts the bot uses, e.g. Google's; opens the row's menu popover. */
  accounts?: { label: string; onClick: () => void } | null
  /** More access on the connected account: GitHub repositories or organizations, or another workspace. */
  add?:
    | { label: string; onClick: () => void }
    | Omit<React.ComponentProps<typeof ConnectorPageBrowserMenuEntry>, 'icon'>
    | null
  /** Another account of the owner's on the service, e.g. a second GitHub login. */
  addAccount?: { label: string; onClick: () => void } | null
  link?: { label: string; onClick: () => void } | null
  /** Something the connector offers but doesn't need, e.g. newer permissions, or reading it again. */
  update?: { label: string; onClick: () => void } | null
  /** Ends something under way, e.g. a setup run. */
  stop?: { label: string; onClick: () => void } | null
  remove?: { label: string; onSelect: () => void; disabled?: boolean } | null
}

/** A popover a menu item opens, anchored to the ⋯ button; `content` is its PopoverContent. */
export type BotConnectorMenuPopover = {
  open: boolean
  onOpenChange: (open: boolean) => void
  content: React.ReactNode
}

export function BotConnectorMenu({
  name,
  actions,
  alwaysShown = false,
  popover
}: {
  name: string
  actions: BotConnectorActions
  /** On a connector's page; a row shows it on hover, focus or open. */
  alwaysShown?: boolean
  popover?: BotConnectorMenuPopover
}): React.JSX.Element | null {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  // Set while Choose accounts… hands focus to its popover, so only that close skips returning to ⋯.
  const openingPopover = useRef(false)
  const popoverOpen = popover?.open === true
  const wasOpen = useRef(popoverOpen)
  useEffect(() => {
    // The popover is anchored, not triggered, so its close hands focus back to ⋯ here; only when
    // focus left with it (Escape, Save), not after a click that put focus on another control.
    if (wasOpen.current && !popoverOpen) {
      requestAnimationFrame(() => {
        const focused = document.activeElement
        if (!focused || focused === document.body) {
          triggerRef.current?.focus()
        }
      })
    }
    wasOpen.current = popoverOpen
  }, [popoverOpen])
  const { accounts, add, addAccount, extra, link, update, stop, remove } = actions
  const hasExtra = Boolean(extra && extra.length > 0)
  if (!accounts && !add && !addAccount && !hasExtra && !link && !update && !stop && !remove) {
    return null
  }
  const trigger = (
    // Over the stretched name button, so it opens the menu rather than the row; shown on hover, focus or open.
    <span
      data-shown={alwaysShown || popover?.open === true}
      className="relative shrink-0 opacity-0 group-hover:opacity-100 group-data-[state=open]:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100 data-[shown=true]:opacity-100"
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          variant="ghost"
          size="icon-xs"
          aria-label={t('bots.connector.actions', '{{name}} actions', { name })}
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
    </span>
  )
  const menu = (
    <DropdownMenu modal={false}>
      {popover ? <PopoverAnchor asChild>{trigger}</PopoverAnchor> : trigger}
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          // The popover the item opens takes focus; handing it back to ⋯ would close it.
          if (openingPopover.current) {
            event.preventDefault()
            openingPopover.current = false
          }
        }}
      >
        {hasExtra ? (
          <>
            {extra!.map((item) => (
              <DropdownMenuItem key={item.key} disabled={item.disabled} onSelect={item.onClick}>
                {item.icon}
                {item.label}
              </DropdownMenuItem>
            ))}
            {accounts || add || addAccount || link || update || stop ? (
              <DropdownMenuSeparator />
            ) : null}
          </>
        ) : null}
        {accounts ? (
          <DropdownMenuItem
            onSelect={() => {
              openingPopover.current = popover !== undefined
              accounts.onClick()
            }}
          >
            <UserRoundCheck />
            {accounts.label}
          </DropdownMenuItem>
        ) : null}
        {add && 'onChoose' in add ? (
          <ConnectorPageBrowserMenuEntry {...add} icon={<Plus />} />
        ) : add ? (
          <DropdownMenuItem onSelect={add.onClick}>
            <Plus />
            {add.label}
          </DropdownMenuItem>
        ) : null}
        {addAccount ? (
          <DropdownMenuItem onSelect={addAccount.onClick}>
            <Plus />
            {addAccount.label}
          </DropdownMenuItem>
        ) : null}
        {link ? (
          <DropdownMenuItem onSelect={link.onClick}>
            <ExternalLink />
            {link.label}
          </DropdownMenuItem>
        ) : null}
        {update ? (
          <DropdownMenuItem onSelect={update.onClick}>
            <RefreshCw />
            {update.label}
          </DropdownMenuItem>
        ) : null}
        {stop ? (
          <DropdownMenuItem onSelect={stop.onClick}>
            <CircleStop />
            {stop.label}
          </DropdownMenuItem>
        ) : null}
        {(accounts || add || addAccount || hasExtra || link || update || stop) && remove ? (
          <DropdownMenuSeparator />
        ) : null}
        {remove ? (
          <DropdownMenuItem
            variant="destructive"
            disabled={remove.disabled}
            onSelect={remove.onSelect}
          >
            <Unplug />
            {remove.label}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return popover ? (
    <Popover open={popover.open} onOpenChange={popover.onOpenChange}>
      {menu}
      {popover.content}
    </Popover>
  ) : (
    menu
  )
}

export type BotConnectorRowFrameProps = {
  icon: React.ReactNode
  /** Replaces the muted tile around `icon`, e.g. an app's own logo on its brand tile. */
  logo?: React.ReactNode
  name: string | BotConnectorTitle
  description: React.ReactNode
  /** Null while all is well: a row shows a status only when something needs the owner. */
  status: BotConnectorStatus | null
  checking?: boolean
  fix?: BotConnectorFix | null
  /** Before the status, e.g. pending access requests. */
  notice?: React.ReactNode
  /** Between the status and the chevron. */
  trailing?: React.ReactNode
  actions?: BotConnectorActions
  /** A popover a menu item opens, anchored to ⋯. */
  menuPopover?: BotConnectorMenuPopover
  /** Open on first mount, and again whenever it turns true (e.g. once a row needs the owner); closing is the owner's. */
  defaultOpen?: boolean
  /** The panel spans the row from the icon, for a list of its own. */
  widePanel?: boolean
  /** In a narrow connectors panel, the body spans the row as `widePanel` does. */
  narrowSpans?: boolean
  /** On its page, the description shows in full under the header; in the list, one line. */
  wrapDescription?: boolean
  children: React.ReactNode
}

export function RowName({ name }: { name: string | BotConnectorTitle }): React.ReactNode {
  if (typeof name === 'string') {
    return name
  }
  return (
    <>
      {/* The service (with the separator) gives way first, so a narrow row still names its place. */}
      <span className="min-w-0 shrink-[1000] truncate whitespace-pre">
        {name.name ? `${name.service}${botConnectorTitleSeparator()}` : name.service}
      </span>
      {name.name ? <span className="min-w-0 truncate">{name.name}</span> : null}
    </>
  )
}

/** Says how a row's Check again went; mounted while offered, so its first words are announced. */
export function RowRecheckStatus({
  offered,
  text
}: {
  offered: boolean
  text: string
}): React.JSX.Element | null {
  return offered || text ? (
    <span role="status" className="sr-only">
      {text}
    </span>
  ) : null
}

/** The fix when the row needs the owner, else its status, if any. */
export function RowFixOrStatus({
  props,
  onOpen,
  fallbackFocusRef
}: {
  props: BotConnectorRowFrameProps
  onOpen: () => void
  fallbackFocusRef?: React.RefObject<HTMLElement | null>
}): React.JSX.Element | null {
  const { fix, actions } = props
  const restoreFocus = useRef(false)
  const hasFix = Boolean(fix && !fix.listOnly)
  // Ref cleanup runs before React removes the button from the DOM, so activeElement is still accurate even if Chrome fires blur during removal.
  const fixButtonRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node) {
      return
    }
    return () => {
      restoreFocus.current = document.activeElement === node
    }
  }, [])
  useLayoutEffect(() => {
    if (!hasFix && restoreFocus.current) {
      restoreFocus.current = false
      const active = document.activeElement
      if (!active || active === document.body) {
        fallbackFocusRef?.current?.focus({ preventScroll: true })
      }
    }
  }, [hasFix, fallbackFocusRef])
  if (fix && !fix.listOnly) {
    return (
      <span className="relative shrink-0">
        <Button
          ref={fixButtonRef}
          variant={actions ? 'outline' : 'link'}
          size="xs"
          className="relative"
          disabled={fix.disabled && !fix.busy}
          aria-disabled={fix.busy || undefined}
          onClick={() => {
            if (fix.busy) {
              return
            }
            if (fix.opensRow) {
              onOpen()
            }
            fix.onClick()
          }}
        >
          {/* The label keeps its width and accessible name under the spinner. */}
          <span className={fix.busy ? 'opacity-0' : undefined}>{fix.label}</span>
          {fix.busy ? (
            <span className="absolute inset-0 flex items-center justify-center">
              <LoadingSpinner className="size-3" />
            </span>
          ) : null}
        </Button>
      </span>
    )
  }
  return props.status || props.checking ? (
    <ConnectorStatus
      label={props.status?.label ?? ''}
      tone={props.status?.tone ?? 'neutral'}
      checking={props.checking === true}
    />
  ) : null
}
