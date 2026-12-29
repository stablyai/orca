import type React from 'react'
import { MoreHorizontal, Server } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import { Button } from '../../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

export type ServerRowStatusTone = 'success' | 'warning' | 'destructive' | 'muted'

export type ServerRowStatus = {
  label: string
  tone: ServerRowStatusTone
  busy?: boolean
}

const STATUS_DOT_CLASS: Record<ServerRowStatusTone, string> = {
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  destructive: 'bg-destructive',
  muted: 'bg-muted-foreground'
}

const STATUS_LABEL_CLASS: Record<ServerRowStatusTone, string> = {
  success: 'text-muted-foreground',
  warning: 'text-muted-foreground',
  destructive: 'text-destructive',
  muted: 'text-muted-foreground'
}

export function ServerRowChip({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="max-w-full shrink-0 truncate rounded border border-border bg-accent px-1.5 py-px text-3xs leading-4 text-muted-foreground">
      {children}
    </span>
  )
}

/** A plain muted label beside the name, such as Default, for rows that drop chip boxes. */
export function ServerRowTag({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <span className="shrink-0 text-xs text-muted-foreground">{children}</span>
}

export function ServerRowStatusLabel({ status }: { status: ServerRowStatus }): React.JSX.Element {
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {status.busy ? (
        <LoadingSpinner className="size-3 shrink-0" />
      ) : (
        <span className={cn('size-2 shrink-0 rounded-full', STATUS_DOT_CLASS[status.tone])} />
      )}
      <span className={cn('truncate', STATUS_LABEL_CLASS[status.tone])}>{status.label}</span>
    </span>
  )
}

type ServerListRowProps = {
  sectionId?: string
  name: string
  /** Who the host is (OS · machine), kept beside the name whatever the meta line says. */
  descriptor?: string | null
  icon?: React.ReactNode
  chips?: React.ReactNode
  meta?: React.ReactNode
  status: ServerRowStatus | null
  primaryAction?: React.ReactNode
  stackPrimaryActionOnNarrow?: boolean
  /** DropdownMenu items; null keeps the slot so columns stay aligned. */
  menuItems?: React.ReactNode
  menuTriggerRef?: React.Ref<HTMLButtonElement>
  menuDisabled?: boolean
  footer?: React.ReactNode
  /** Inline status puts the status dot before the name and any non-healthy label on the meta line. */
  layout?: 'columns' | 'inline-status'
}

export function ServerListRow(props: ServerListRowProps): React.JSX.Element {
  return props.layout === 'inline-status' ? (
    <InlineStatusServerListRow {...props} />
  ) : (
    <ColumnServerListRow {...props} />
  )
}

function ServerRowMenu({
  name,
  menuItems,
  menuDisabled,
  triggerRef
}: {
  name: string
  menuItems: React.ReactNode
  menuDisabled: boolean
  triggerRef?: React.Ref<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={menuDisabled}
              aria-label={t(
                'auto.components.settings.serverList.moreActions',
                'More actions for {{name}}',
                { name }
              )}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {t('auto.components.settings.serverList.moreActionsTooltip', 'More actions')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-52">
        {menuItems}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Healthy rows show only the dot; any other status is spelled out on the meta line. */
export function isHealthyServerRowStatus(status: ServerRowStatus): boolean {
  return status.tone === 'success' && !status.busy
}

function InlineStatusServerListRow({
  sectionId,
  name,
  descriptor,
  icon,
  chips,
  meta,
  status,
  primaryAction,
  menuItems,
  menuTriggerRef,
  menuDisabled = false,
  footer
}: ServerListRowProps): React.JSX.Element {
  const healthy = status ? isHealthyServerRowStatus(status) : false
  return (
    <div data-settings-section={sectionId} className="@container/server-row scroll-mt-8">
      {/* Narrow rows move the recovery action under the text so neither overlaps the other. */}
      <div className="grid min-h-12 grid-cols-[auto_minmax(0,1fr)_auto_1.5rem] items-center gap-x-2 gap-y-1 px-4 py-2">
        <span className="col-start-1 row-start-1 shrink-0 text-muted-foreground">
          {icon ?? <Server className="size-4" />}
        </span>
        <div className="col-start-2 row-start-1 min-w-0 @max-xs/server-row:col-end-4">
          <div className="flex min-w-0 items-center gap-1.5">
            {status ? (
              status.busy ? (
                <LoadingSpinner className="size-3 shrink-0" />
              ) : (
                <span
                  aria-hidden
                  className={cn('size-2 shrink-0 rounded-full', STATUS_DOT_CLASS[status.tone])}
                />
              )
            ) : null}
            <span className="min-w-0 truncate text-sm font-medium">{name}</span>
            {status && healthy ? <span className="sr-only">{status.label}</span> : null}
            {descriptor ? (
              <span className="min-w-0 truncate text-xs text-muted-foreground">{descriptor}</span>
            ) : null}
            {chips}
          </div>
          {(status && !healthy) || meta ? (
            <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              {status && !healthy ? (
                <>
                  <span
                    className={cn(
                      'min-w-0 shrink-0 truncate @max-xs/server-row:shrink',
                      STATUS_LABEL_CLASS[status.tone]
                    )}
                  >
                    {status.label}
                  </span>
                  {meta ? (
                    <span aria-hidden className="shrink-0">
                      ·
                    </span>
                  ) : null}
                </>
              ) : null}
              {meta}
            </div>
          ) : null}
        </div>
        {primaryAction ? (
          <div className="col-start-3 row-start-1 flex justify-end @max-xs/server-row:col-start-2 @max-xs/server-row:col-end-4 @max-xs/server-row:row-start-2">
            {primaryAction}
          </div>
        ) : null}
        <div className="col-start-4 row-start-1 flex justify-end">
          {menuItems ? (
            <ServerRowMenu
              name={name}
              menuItems={menuItems}
              menuDisabled={menuDisabled}
              triggerRef={menuTriggerRef}
            />
          ) : null}
        </div>
      </div>
      {footer ? <div className="space-y-2 px-4 pb-3 pl-10">{footer}</div> : null}
    </div>
  )
}

function ColumnServerListRow({
  sectionId,
  name,
  descriptor,
  icon,
  chips,
  meta,
  status,
  primaryAction,
  stackPrimaryActionOnNarrow = false,
  menuItems,
  menuTriggerRef,
  menuDisabled = false,
  footer
}: ServerListRowProps): React.JSX.Element {
  return (
    <div data-settings-section={sectionId} className="@container/server-row scroll-mt-8">
      <div className="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1 px-4 py-2.5 @lg/server-row:grid-cols-[auto_minmax(0,1fr)_8rem_minmax(6rem,max-content)_1.5rem]">
        <span className="shrink-0 text-muted-foreground">
          {icon ?? <Server className="size-4" />}
        </span>
        <div className="contents @lg/server-row:block">
          <div className="contents @lg/server-row:flex @lg/server-row:min-w-0 @lg/server-row:items-center @lg/server-row:gap-2">
            <div
              className={cn(
                'col-start-2 row-start-1 flex min-w-0 items-center gap-2 @lg/server-row:contents',
                stackPrimaryActionOnNarrow && '@max-xs/server-row:col-end-4'
              )}
            >
              <span className="max-w-full truncate text-sm font-medium @max-lg/server-row:shrink-0">
                {name}
              </span>
              {descriptor ? (
                <span className="truncate text-xs text-muted-foreground">{descriptor}</span>
              ) : null}
            </div>
            <div className="col-span-3 col-start-2 flex min-w-0 flex-wrap gap-1 empty:hidden @lg/server-row:shrink-0 @lg/server-row:flex-nowrap">
              {chips}
            </div>
          </div>
          {meta ? (
            <div className="col-span-3 col-start-2 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              {meta}
            </div>
          ) : null}
        </div>
        <div className="col-span-3 col-start-2 empty:hidden @lg/server-row:col-span-1 @lg/server-row:col-start-3 @lg/server-row:row-start-1">
          {status ? <ServerRowStatusLabel status={status} /> : null}
        </div>
        <div
          className={cn(
            'col-start-3 row-start-1 flex justify-end @lg/server-row:col-start-4',
            stackPrimaryActionOnNarrow &&
              '@max-xs/server-row:col-span-4 @max-xs/server-row:col-start-1 @max-xs/server-row:row-start-auto'
          )}
        >
          {primaryAction}
        </div>
        <div className="col-start-4 row-start-1 flex justify-end @lg/server-row:col-start-5">
          {menuItems ? (
            <ServerRowMenu
              name={name}
              menuItems={menuItems}
              menuDisabled={menuDisabled}
              triggerRef={menuTriggerRef}
            />
          ) : null}
        </div>
      </div>
      {footer ? <div className="space-y-2 px-4 pb-3 pl-11">{footer}</div> : null}
    </div>
  )
}

export function ServerRowDetailsToggle({
  expanded,
  onToggle
}: {
  expanded: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      className="shrink-0 cursor-pointer rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded
        ? t('auto.components.settings.serverList.hideDetails', 'Hide details')
        : t('auto.components.settings.serverList.details', 'Details')}
    </button>
  )
}
