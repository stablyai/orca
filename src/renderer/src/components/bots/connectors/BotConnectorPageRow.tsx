import React, { useEffect, useId, useRef } from 'react'
import { ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AttentionDot } from '../needs-you/AttentionDot'
import { BARE_LOGO_BOX, BotLogoBare } from '../apps/BotAppRow'
import {
  BotConnectorPageSections,
  BotConnectorRowKey,
  openBotConnectorPage
} from '@/lib/bots/settings/bot-connector-page'
import {
  BotConnectorMenu,
  RowFixOrStatus,
  RowName,
  STATUS_DOT_CLASSES,
  type BotConnectorRowFrameProps
} from './bot-connector-row-parts'
import { botConnectorTitleText } from './bot-connector-titles'

/** A connector list's row, or its own page while that shows; its dialogs stay mounted either way. */
export function BotConnectorPageRow({
  rowKey,
  page,
  onOpen,
  openLabel,
  selected = false,
  muted = false,
  emphasized = false,
  ...props
}: BotConnectorRowFrameProps & {
  rowKey: string
  page: string | null
  /** What a click does in place of opening the row's page, e.g. a person's tabs; null opens nothing. */
  onOpen?: (() => void) | null
  /** What a screen reader calls the row, where its name alone is not enough. */
  openLabel?: string
  /** What the row stands for is showing, e.g. the person whose tabs are up. */
  selected?: boolean
  /** Greyed out: asked, not in yet. */
  muted?: boolean
  /** Something new since the owner looked. */
  emphasized?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const shown = page === rowKey
  const open = (): void => openBotConnectorPage(rowKey)
  // A chevron promises a page of its own; a row with another act has none.
  const opensPage = onOpen === undefined
  const openRow = opensPage ? open : onOpen
  const secondLineId = useId()
  const hasSecondLine = Boolean(props.fix || props.status || props.description)
  const rowButton = useRef<HTMLButtonElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const wasShown = useRef(false)
  useEffect(() => {
    // Into the page: focus Back. Back to the list: focus the row that opened it.
    if (shown && !wasShown.current) {
      backButton.current?.focus({ preventScroll: true })
    } else if (!shown && wasShown.current && page === null) {
      rowButton.current?.focus()
    }
    wasShown.current = shown
  }, [shown, page])
  // Continue an explicitly started sign-in when the owner is still on the list.
  const defaultOpen = props.defaultOpen ?? false
  const sawDefaultOpen = useRef(defaultOpen)
  useEffect(() => {
    if (defaultOpen && !sawDefaultOpen.current && page === null) {
      openBotConnectorPage(rowKey)
    }
    sawDefaultOpen.current = defaultOpen
  }, [defaultOpen, page, rowKey])
  const { actions, name } = props
  const nameText = typeof name === 'string' ? name : botConnectorTitleText(name)
  return (
    <div
      hidden={page !== null && !shown}
      className={
        shown
          ? 'flex flex-col motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-2 motion-safe:duration-150'
          : 'group'
      }
    >
      {shown ? (
        <>
          <Button
            ref={backButton}
            variant="ghost"
            size="xs"
            className="-ml-1.5 self-start"
            onClick={() => openBotConnectorPage(null)}
          >
            <ChevronLeft />
            {t('settings.bots.connectors', 'Connectors')}
          </Button>
          <div className="flex items-start gap-3 pt-3 pb-1">
            <span className="shrink-0 *:size-10!">
              {props.logo ?? (
                <span className="flex items-center justify-center rounded-lg bg-muted">
                  {props.icon}
                </span>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="line-clamp-2 text-base leading-5 font-semibold break-words">
                {nameText}
              </h2>
              {props.wrapDescription ? null : (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{props.description}</p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
              {props.notice}
              <RowFixOrStatus
                props={props.status?.listOnly ? { ...props, status: null } : props}
                onOpen={open}
                fallbackFocusRef={backButton}
              />
              {props.trailing}
              {actions ? (
                <BotConnectorMenu
                  name={nameText}
                  actions={actions}
                  alwaysShown
                  popover={props.menuPopover}
                />
              ) : null}
            </div>
          </div>
          {/* Full width, so a narrow panel's fix doesn't squeeze it into a column. */}
          {props.wrapDescription ? (
            <p className="pb-1 text-xs break-words text-muted-foreground">{props.description}</p>
          ) : null}
        </>
      ) : (
        <div
          className={cn(
            'group/header relative flex min-h-[52px] items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-accent/40',
            selected && 'bg-accent hover:bg-accent'
          )}
        >
          {/* Every row's logo is its bare mark in one 20 px box; the page's heading keeps its tile. */}
          <BotLogoBare.Provider value>
            {props.logo ?? (
              <span className={cn(BARE_LOGO_BOX, 'text-muted-foreground')}>{props.icon}</span>
            )}
          </BotLogoBare.Provider>
          <div className="min-w-0 flex-1">
            {/* Stretched over the row, so a click anywhere but the fix opens its page. */}
            {openRow ? (
              <button
                ref={rowButton}
                type="button"
                onClick={openRow}
                aria-label={openLabel}
                aria-describedby={hasSecondLine ? secondLineId : undefined}
                className={cn(
                  'flex max-w-full min-w-0 text-left text-sm outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50',
                  emphasized ? 'font-semibold' : 'font-medium',
                  !opensPage && 'wrap-anywhere'
                )}
              >
                <RowName name={name} />
              </button>
            ) : (
              <span
                className={cn(
                  'flex max-w-full min-w-0 text-sm font-medium',
                  !opensPage && 'wrap-anywhere',
                  muted && 'text-muted-foreground'
                )}
              >
                <RowName name={name} />
              </span>
            )}
            {/* What needs the owner takes the line; its fix waits on the page. */}
            {props.fix || props.status ? (
              <p
                id={secondLineId}
                className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
              >
                {props.fix ? (
                  <AttentionDot />
                ) : (
                  <span
                    className={STATUS_DOT_CLASSES[props.status?.tone ?? 'neutral']}
                    aria-hidden
                  />
                )}
                <span className="truncate">{props.fix?.label ?? props.status?.label}</span>
              </p>
            ) : props.description ? (
              <p
                id={secondLineId}
                className={cn(
                  'text-xs text-muted-foreground',
                  opensPage ? 'truncate' : 'wrap-anywhere'
                )}
              >
                {props.description}
              </p>
            ) : null}
          </div>
          {props.notice}
          {props.checking ? (
            <LoaderCircle className="size-4 shrink-0 animate-spin text-muted-foreground" />
          ) : null}
          {props.trailing}
          {opensPage ? (
            <ChevronRight
              aria-hidden
              className="pointer-events-none size-4 shrink-0 text-muted-foreground group-hover/header:text-foreground"
            />
          ) : null}
        </div>
      )}
      <div hidden={!shown} className={shown ? 'flex flex-col' : undefined}>
        <BotConnectorRowKey.Provider value={null}>
          <BotConnectorPageSections.Provider value={shown}>
            {props.children}
          </BotConnectorPageSections.Provider>
        </BotConnectorRowKey.Provider>
      </div>
    </div>
  )
}
