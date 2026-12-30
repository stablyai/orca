// Settings › Orca Account › Linked accounts: the Slack, GitHub and Linear people linked to the account,
// several per service. Presentational; LinkedAccountsSettings feeds it the host's state.
import { useMemo, useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  SettingsGroup,
  SettingsGroupScrollRows
} from '@/components/settings/section-layout/SettingsGroup'
import { BotAppBrandLogo } from '@/components/bots/apps/BotAppBrandLogo'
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

const ROW = 'flex items-center gap-3 py-3'

function serviceLabel(source: ConnectorLinkSource): string {
  return BOT_CONNECTORS.find((entry) => entry.id === source)?.label ?? source
}

// The cloud keeps no names of Teams, and an id says nothing.
const isNamelessTeams = ({ source, name }: ConnectorLink): boolean => source === 'teams' && !name

const shownLinkName = (link: ConnectorLink): string =>
  isNamelessTeams(link) ? serviceLabel(link.source) : link.name || link.userId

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
  const name = shownLinkName(link)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="muted-field-icon">
          {t('settings.linkedAccounts.unlink', 'Unlink')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div className="space-y-3 p-3.5">
          <div className="space-y-1 wrap-anywhere">
            <p className="text-sm font-medium">
              {isNamelessTeams(link) && !link.workspaceName
                ? t('settings.linkedAccounts.unlinkTitleService', 'Unlink {{service}}?', {
                    service: label
                  })
                : link.workspaceName
                  ? t(
                      'settings.linkedAccounts.unlinkTitleIn',
                      'Unlink {{name}} in {{workspace}}?',
                      {
                        name,
                        workspace: link.workspaceName
                      }
                    )
                  : t('settings.linkedAccounts.unlinkTitle', 'Unlink {{name}} on {{service}}?', {
                      name,
                      service: label
                    })}
            </p>
            <p className="text-xs text-muted-foreground">
              {link.source === 'teams'
                ? t(
                    'settings.linkedAccounts.unlinkNoteTeams',
                    'Bots shared with you won’t know it’s you there, and your own bots there stop answering until you sign in to Microsoft again.'
                  )
                : link.workspaceName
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
  const intlLocale = useIntlLocale()
  const label = serviceLabel(source)
  return (
    <>
      {links.map((link) => (
        <div key={`${link.workspaceId}\0${link.userId}`} data-settings-row="" className={ROW}>
          <BotAppBrandLogo app={{ id: source }} />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="truncate text-sm font-medium">{shownLinkName(link)}</p>
            <p className="truncate text-xs text-muted-foreground">
              {isNamelessTeams(link)
                ? [
                    link.workspaceName,
                    t('settings.linkedAccounts.linkedOn', 'Linked {{date}}', {
                      date: new Date(link.linkedAt).toLocaleString(intlLocale, {
                        dateStyle: 'medium',
                        timeStyle: 'short'
                      })
                    })
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : link.workspaceName
                  ? `${label} · ${link.workspaceName}`
                  : label}
            </p>
          </div>
          <UnlinkButton link={link} label={label} onUnlink={onUnlink} />
        </div>
      ))}
      {trip?.waiting ? (
        <div data-settings-row="" className={ROW}>
          <BotAppBrandLogo app={{ id: source }} />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="truncate text-sm font-medium">{label}</p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
              <span className="truncate">
                {t('settings.linkedAccounts.waiting', 'Waiting for {{service}}…', {
                  service: label
                })}
              </span>
            </p>
          </div>
          <Button size="sm" variant="muted-field-icon" onClick={() => onCancel(source)}>
            {t('settings.linkedAccounts.cancel', 'Cancel')}
          </Button>
        </div>
      ) : links.length === 0 ? (
        <div data-settings-row="" className={ROW}>
          <BotAppBrandLogo app={{ id: source }} />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="truncate text-sm font-medium">{label}</p>
            <p className="truncate text-xs text-muted-foreground">
              {t('settings.linkedAccounts.none', 'Not linked')}
            </p>
          </div>
          {canStartLink(trip) ? (
            <Button size="sm" variant="outline" onClick={() => onLink(source)}>
              {t('settings.linkedAccounts.link', 'Link')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {trip?.error ? (
        <p role="alert" className="pb-3 pl-11 text-xs text-destructive">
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
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm">
          <Plus />
          {t('settings.linkedAccounts.linkAccount', 'Link account')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {sources.map((source) => {
          const service = serviceLabel(source)
          return (
            <DropdownMenuItem key={source} onSelect={() => onLink(source)}>
              <BotAppBrandLogo app={{ id: source }} size="xs" />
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
  sources: offered = CONNECTOR_LINK_SOURCES,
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
  const title = t('settings.linkedAccounts.title', 'Linked accounts')
  const linksBySource = useMemo(() => Map.groupBy(links, (link) => link.source), [links])
  // Teams has no Link button ("Link Orca account" in Teams does it), so without a link there is nothing to show.
  const sources = offered.filter((source) => source !== 'teams' || linksBySource.has(source))
  // One row per link, or one placeholder row for a service with none or a sign-in waiting.
  const rowCount = sources.reduce((count, source) => {
    const linked = linksBySource.get(source)?.length ?? 0
    return count + linked + (trips[source]?.waiting || linked === 0 ? 1 : 0)
  }, 0)
  return (
    <SettingsGroup
      title={title}
      wrapAction
      description={t(
        'settings.linkedAccounts.description',
        'Lets bots shared with you know it’s you on each service.'
      )}
      action={
        <LinkAccountMenu
          sources={sources}
          linksBySource={linksBySource}
          trips={trips}
          onLink={onLink}
        />
      }
    >
      <SettingsGroupScrollRows rowCount={rowCount} label={title} preserveRowState>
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
      </SettingsGroupScrollRows>
    </SettingsGroup>
  )
}
