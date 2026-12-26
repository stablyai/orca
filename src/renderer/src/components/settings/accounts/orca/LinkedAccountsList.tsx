// Settings › Orca Account › Linked accounts: the Slack, GitHub and Linear people linked to the account,
// several per service. Presentational; LinkedAccountsSettings feeds it the host's state.
import { useMemo, useState, type ComponentType } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSubsectionHeader } from '@/components/settings/form-controls/SettingsFormControls'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '@/components/settings/section-layout/SettingsGroup'
import { BOT_CONNECTORS } from '@/components/bots/connectors/bot-connectors'
import {
  CONNECTOR_LINK_SOURCES,
  type ConnectorLink,
  type ConnectorLinkSource
} from '../../../../../../shared/connectors/connector-links-contract'

/** One service's sign-in trip: `null` where this window can't start one; `canLink` false where the
 *  host's cloud has no sign-in for the service. */
export type LinkedAccountsTrip = { waiting: boolean; error: string | null; canLink: boolean } | null

type Trips = Readonly<Partial<Record<ConnectorLinkSource, LinkedAccountsTrip>>>

const ROW = 'group flex h-10 items-center gap-3 rounded-md px-2.5'
const ROW_HOVER =
  'hover:bg-accent/50 focus-within:bg-accent/50 has-[[data-state=open]]:bg-accent/50'
// Kept focusable while hidden so keyboard users reach it; focus inside the row reveals it.
const REVEAL =
  'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-[[data-state=open]]:opacity-100'

function connectorOf(source: ConnectorLinkSource): {
  label: string
  Icon: ComponentType<{ className?: string }> | undefined
} {
  const connector = BOT_CONNECTORS.find((entry) => entry.id === source)
  return { label: connector?.label ?? source, Icon: connector?.Icon }
}

function canStartLink(trip: LinkedAccountsTrip): boolean {
  return Boolean(trip?.canLink && !trip.waiting)
}

function UnlinkButton({
  link,
  label,
  onUnlink
}: {
  link: ConnectorLink
  label: string
  onUnlink: (link: ConnectorLink) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const name = link.name || link.userId
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <span className={REVEAL}>
        <PopoverTrigger asChild>
          <Button size="sm" variant="muted-field-icon">
            {t('settings.linkedAccounts.unlink', 'Unlink')}
          </Button>
        </PopoverTrigger>
      </span>
      <PopoverContent align="end" className="w-72">
        <div className="space-y-3 p-3.5">
          <div className="space-y-1">
            <p className="text-sm font-medium">
              {link.workspaceName
                ? t('settings.linkedAccounts.unlinkTitleIn', 'Unlink {{name}} in {{workspace}}?', {
                    name,
                    workspace: link.workspaceName
                  })
                : t('settings.linkedAccounts.unlinkTitle', 'Unlink {{name}} on {{service}}?', {
                    name,
                    service: label
                  })}
            </p>
            <p className="text-xs text-muted-foreground">
              {link.workspaceName
                ? t(
                    'settings.linkedAccounts.unlinkNoteWorkspace',
                    'Bots shared with you won’t know it’s you in that workspace.'
                  )
                : t(
                    'settings.linkedAccounts.unlinkNote',
                    'Bots shared with you won’t know it’s you on {{service}}.',
                    { service: label }
                  )}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
              {t('settings.linkedAccounts.cancel', 'Cancel')}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                setOpen(false)
                onUnlink(link)
              }}
            >
              {t('settings.linkedAccounts.unlink', 'Unlink')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function LinkedAccountsSourceRows({
  source,
  links,
  trip,
  onLink,
  onCancel,
  onUnlink
}: {
  source: ConnectorLinkSource
  links: readonly ConnectorLink[]
  trip: LinkedAccountsTrip
  onLink: (source: ConnectorLinkSource) => void
  onCancel: (source: ConnectorLinkSource) => void
  onUnlink: (link: ConnectorLink) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { label, Icon } = connectorOf(source)
  const glyph = Icon ? <Icon className="size-3.5 shrink-0" /> : <span className="size-3.5" />
  return (
    <>
      {links.map((link) => (
        <div key={`${link.workspaceId}\0${link.userId}`} className={cn(ROW, ROW_HOVER)}>
          {glyph}
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <p className="truncate text-sm">{link.name || link.userId}</p>
            <p className="truncate text-xs text-muted-foreground">
              {link.workspaceName ? `${label} · ${link.workspaceName}` : label}
            </p>
          </div>
          <UnlinkButton link={link} label={label} onUnlink={onUnlink} />
        </div>
      ))}
      {trip?.waiting ? (
        <div className={ROW}>
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 truncate text-sm">
            {t('settings.linkedAccounts.waiting', 'Waiting for {{service}}…', { service: label })}
          </p>
          <Button size="sm" variant="muted-field-icon" onClick={() => onCancel(source)}>
            {t('settings.linkedAccounts.cancel', 'Cancel')}
          </Button>
        </div>
      ) : links.length === 0 ? (
        <div className={cn(ROW, canStartLink(trip) && ROW_HOVER)}>
          {glyph}
          <p className="min-w-0 flex-1 truncate text-sm">{label}</p>
          {/* "Not linked" and Link share one cell, so hover swaps them in place. */}
          <div className="grid items-center justify-items-end">
            <p
              className={cn(
                'col-start-1 row-start-1 pr-3 text-xs text-muted-foreground',
                canStartLink(trip) && 'group-hover:invisible group-focus-within:invisible'
              )}
            >
              {t('settings.linkedAccounts.none', 'Not linked')}
            </p>
            {canStartLink(trip) ? (
              <span className={cn('col-start-1 row-start-1', REVEAL)}>
                <Button size="sm" variant="muted-field-icon" onClick={() => onLink(source)}>
                  {t('settings.linkedAccounts.link', 'Link')}
                </Button>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {trip?.error ? (
        <p role="alert" className="px-2.5 pb-1 pl-9 text-xs text-destructive">
          {trip.error}
        </p>
      ) : null}
    </>
  )
}

function LinkAccountMenu({
  sources: visibleSources,
  linksBySource,
  trips,
  onLink
}: {
  sources: readonly ConnectorLinkSource[]
  linksBySource: ReadonlyMap<ConnectorLinkSource, readonly ConnectorLink[]>
  trips: Trips
  onLink: (source: ConnectorLinkSource) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const sources = visibleSources.filter((source) => canStartLink(trips[source] ?? null))
  if (sources.length === 0) {
    return null
  }
  const label = t('settings.linkedAccounts.linkAccount', 'Link account')
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="muted-field-icon" size="icon-xs" aria-label={label} className="mr-2">
              <Plus className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-52">
        {sources.map((source) => {
          const { label: service, Icon } = connectorOf(source)
          return (
            <DropdownMenuItem key={source} onSelect={() => onLink(source)}>
              {Icon ? <Icon className="size-3.5" /> : null}
              <span className="flex-1">{service}</span>
              {linksBySource.has(source) ? (
                <span className="text-xs text-muted-foreground">
                  {t('settings.linkedAccounts.anotherAccount', 'Another account')}
                </span>
              ) : null}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function LinkedAccountsList({
  sources = CONNECTOR_LINK_SOURCES,
  links,
  trips,
  onLink,
  onCancel,
  onUnlink
}: {
  sources?: readonly ConnectorLinkSource[]
  links: readonly ConnectorLink[]
  trips: Trips
  onLink: (source: ConnectorLinkSource) => void
  onCancel: (source: ConnectorLinkSource) => void
  onUnlink: (link: ConnectorLink) => void
}): React.JSX.Element {
  const t = useTranslate()
  const linksBySource = useMemo(() => Map.groupBy(links, (link) => link.source), [links])
  // One row per link, or one placeholder row for a service with none or a sign-in waiting.
  const rowCount = sources.reduce((count, source) => {
    const linked = linksBySource.get(source)?.length ?? 0
    return count + linked + (trips[source]?.waiting || linked === 0 ? 1 : 0)
  }, 0)
  return (
    <section className="space-y-2">
      <SettingsSubsectionHeader
        className="items-center"
        title={t('settings.linkedAccounts.title', 'Linked accounts')}
        action={
          <LinkAccountMenu
            sources={sources}
            linksBySource={linksBySource}
            trips={trips}
            onLink={onLink}
          />
        }
      />
      <div
        className={cn(
          '-mx-2.5',
          // Rows are h-10; past five the list scrolls with half the sixth in view.
          rowCount > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
            'scrollbar-sleek scrollbar-sleek-persistent max-h-55 overflow-y-auto overscroll-contain'
        )}
      >
        {sources.map((source) => (
          <LinkedAccountsSourceRows
            key={source}
            source={source}
            links={linksBySource.get(source) ?? []}
            trip={trips[source] ?? null}
            onLink={onLink}
            onCancel={onCancel}
            onUnlink={onUnlink}
          />
        ))}
      </div>
    </section>
  )
}
