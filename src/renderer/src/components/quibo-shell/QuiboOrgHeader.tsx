import type React from 'react'
import { ChevronDown, Plug, Server, Settings, Wallet } from 'lucide-react'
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
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { QuiboOpenSettings, QuiboOrgPageId } from './use-quibo-settings-window'

export type QuiboOrgHeaderProps = {
  orgs: readonly QuiboOrgSummary[]
  activeOrg: QuiboOrgSummary | null
  notionConnected: boolean
  appCount: number
  onSelectOrg: (name: string) => void
  onOpenSettings: QuiboOpenSettings
  onOpenOrgPage: (page: QuiboOrgPageId) => void
  onOpenApps: () => void
}

const CHIP = 'rounded-full border px-1.5 py-px text-[11px] leading-4 whitespace-nowrap'
const CHIP_BUTTON = `${CHIP} border-border text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring`

/** The sidebar's top: the organisation's name and menu, with its state below. */
export function QuiboOrgHeader({
  orgs,
  activeOrg,
  notionConnected,
  appCount,
  onSelectOrg,
  onOpenSettings,
  onOpenOrgPage,
  onOpenApps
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
            <DropdownMenuItem onSelect={() => onOpenOrgPage('overview')}>
              <Settings />
              {t('quibo.shell.orgMenu.settings', 'Org settings')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={openIntegrations}>
            <Plug />
            {t('quibo.shell.orgMenu.integrations', 'Integrations')}
          </DropdownMenuItem>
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
