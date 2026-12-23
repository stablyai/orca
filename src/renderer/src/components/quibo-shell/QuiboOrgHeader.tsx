import type React from 'react'
import {
  ChevronDown,
  GitBranch,
  Plug,
  Server,
  Settings,
  UserPlus,
  Users,
  Wallet
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { orgRoleLabel } from './quibo-org-access'
import type { QuiboOrgHosts } from './quibo-org-hosts'
import type { QuiboOpenSettings, QuiboOrgPageId } from './use-quibo-settings-window'

export type QuiboOrgHeaderProps = {
  orgs: readonly QuiboOrgSummary[]
  activeOrg: QuiboOrgSummary | null
  /** The person's role in the organisation; null when the engine does not say. */
  actorRole?: string | null
  /** Null without an organisation. */
  hosts?: QuiboOrgHosts | null
  notionConnected: boolean
  appCount: number
  onSelectOrg: (name: string) => void
  onOpenSettings: QuiboOpenSettings
  onOpenOrgPage: (page: QuiboOrgPageId) => void
  onOpenApps: () => void
  /** Missing when the engine would refuse it. */
  onInvite?: () => void
}

const CHIP = 'rounded-full border px-1.5 py-px text-[11px] leading-4 whitespace-nowrap'
const CHIP_BUTTON = `${CHIP} border-border text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring`

function hostsLabel({ rows, online, checking, complete }: QuiboOrgHosts, t: Translate): string {
  if (checking) {
    return t('quibo.shell.sidebar.hostsChecking', 'Checking machines…')
  }
  return complete
    ? t('quibo.shell.sidebar.hosts', '{{online}}/{{total}} machines online', {
        online,
        total: rows.length
      })
    : t('quibo.shell.sidebar.hostsPartial', '{{online}}/? machines online', { online })
}

/** The sidebar's top: the organisation's name and menu, with its state below. */
export function QuiboOrgHeader({
  orgs,
  activeOrg,
  actorRole = null,
  hosts = null,
  notionConnected,
  appCount,
  onSelectOrg,
  onOpenSettings,
  onOpenOrgPage,
  onOpenApps,
  onInvite
}: QuiboOrgHeaderProps): React.JSX.Element {
  const t = useTranslate()
  const name = activeOrg?.name ?? t('quibo.shell.sidebar.noOrganisation', 'No organisation')
  // Without an organisation there is only the app's own page.
  const openIntegrations = (): void =>
    activeOrg ? onOpenOrgPage('integrations') : onOpenSettings('integrations')
  return (
    <div className="flex flex-col gap-1 border-b border-border p-2">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="quibo-org-menu"
            title={name}
            className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-sm font-semibold text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent"
          >
            <span className="min-w-0 truncate">{name}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          {activeOrg ? (
            <>
              <div className="flex items-center gap-2 px-2 py-1.5">
                <span
                  aria-hidden
                  className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-accent text-2xs font-semibold"
                >
                  {activeOrg.initials}
                </span>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold" title={activeOrg.name}>
                    {activeOrg.name}
                  </div>
                  {actorRole ? (
                    <div className="truncate text-2xs text-muted-foreground">
                      {orgRoleLabel(t, actorRole)}
                    </div>
                  ) : null}
                </div>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onOpenOrgPage('overview')}>
                <Settings />
                {t('quibo.shell.orgMenu.settings', 'Org settings')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onOpenOrgPage('members')}>
                <Users />
                {t('quibo.shell.orgPages.members', 'Members & roles')}
              </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuItem onSelect={openIntegrations}>
            <Plug />
            {t('quibo.shell.orgMenu.integrations', 'Integrations')}
          </DropdownMenuItem>
          {activeOrg ? (
            <DropdownMenuItem onSelect={() => onOpenOrgPage('workflows')}>
              <GitBranch />
              {t('quibo.shell.orgPages.workflows', 'Workflows')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            onSelect={() => (activeOrg ? onOpenOrgPage('remote-hosts') : onOpenSettings('servers'))}
          >
            <Server />
            {t('quibo.shell.orgMenu.remoteHosts', 'Remote hosts')}
          </DropdownMenuItem>
          {activeOrg ? (
            <DropdownMenuItem onSelect={() => onOpenOrgPage('budgets')}>
              <Wallet />
              {t('quibo.shell.orgMenu.budgets', 'Budgets')}
            </DropdownMenuItem>
          ) : null}
          {onInvite ? (
            <DropdownMenuItem onSelect={onInvite}>
              <UserPlus />
              {t('quibo.shell.orgMenu.invite', 'Invite people…')}
            </DropdownMenuItem>
          ) : null}
          {orgs.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>
                {t('quibo.shell.orgMenu.organisations', 'Organisations')}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup value={activeOrg?.name ?? ''} onValueChange={onSelectOrg}>
                {orgs.map((org) => (
                  <DropdownMenuRadioItem key={org.id} value={org.name} title={org.name}>
                    <span className="min-w-0 truncate">{org.name}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <div data-testid="quibo-org-chips" className="flex flex-wrap gap-1 px-2 pb-0.5">
        {activeOrg && !activeOrg.online ? (
          <span
            className={`${CHIP} border-status-warning-border bg-status-warning-background text-status-warning-text`}
          >
            {t('quibo.shell.engine.offline', 'Engine offline')}
          </span>
        ) : null}
        {notionConnected ? (
          <button type="button" onClick={openIntegrations} className={CHIP_BUTTON}>
            {t('quibo.shell.sidebar.notion', 'Notion')}
          </button>
        ) : null}
        {hosts ? (
          <button
            type="button"
            data-testid="quibo-org-hosts-chip"
            title={
              hosts.complete || hosts.checking
                ? undefined
                : t(
                    'quibo.shell.orgPages.hostsUnread',
                    'The computers that the engine knows could not be read, so some may be missing.'
                  )
            }
            onClick={() => onOpenOrgPage('remote-hosts')}
            className={CHIP_BUTTON}
          >
            {hostsLabel(hosts, t)}
          </button>
        ) : null}
        {appCount > 0 ? (
          <button type="button" onClick={onOpenApps} className={CHIP_BUTTON}>
            {t('quibo.shell.sidebar.apps', '{{count}} apps', {
              count: appCount,
              defaultValue_one: '{{count}} app'
            })}
          </button>
        ) : null}
        {!activeOrg && appCount === 0 ? (
          <span className="text-[11px] text-muted-foreground">
            {t('quibo.shell.sidebar.selectComputer', 'Select a computer or add an org')}
          </span>
        ) : null}
      </div>
    </div>
  )
}
