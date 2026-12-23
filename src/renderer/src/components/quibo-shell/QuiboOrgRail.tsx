import type React from 'react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { QuiboAddOrganisationMenu } from './QuiboAddOrganisationMenu'
import { QuiboPersonalMenu } from './QuiboPersonalMenu'
import type { QuiboOrgBadges } from './use-quibo-org-badges'
import type { QuiboAddActions } from './use-quibo-add-organisation'
import type { QuiboOpenSettings } from './use-quibo-settings-window'

type QuiboOrgRailProps = {
  orgs: readonly QuiboOrgSummary[]
  badges: QuiboOrgBadges
  loading: boolean
  activeOrgName: string | null
  onSelectOrg: (name: string) => void
  addActions: QuiboAddActions
  addButtonRef: React.RefObject<HTMLButtonElement | null>
  /** The selected computer answers. */
  online: boolean
  onOpenSettings: QuiboOpenSettings
  settingsActive: boolean
  onSignOut?: () => void
}

export function QuiboOrgRail({
  orgs,
  badges,
  loading,
  activeOrgName,
  onSelectOrg,
  addActions,
  addButtonRef,
  online,
  onOpenSettings,
  settingsActive,
  onSignOut
}: QuiboOrgRailProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <TooltipProvider delayDuration={300}>
      <aside
        data-quibo-org-rail=""
        aria-busy={loading || undefined}
        className="flex w-[52px] shrink-0 flex-col items-center border-r border-[#232327] bg-[#101012] py-2.5 select-none"
      >
        <div className="flex flex-col items-center gap-2">
          {orgs.map((org) => {
            const isActive = org.name === activeOrgName
            const badge = badges.get(org.name) ?? null
            const needs =
              badge === null
                ? t('quibo.shell.orgRail.needsUnread', 'what needs you could not be read')
                : badge > 0
                  ? t('quibo.shell.orgRail.needsYou', '{{count}} need you', {
                      count: badge,
                      defaultValue_one: '{{count}} needs you'
                    })
                  : null
            const label = t('quibo.shell.orgRail.organisation', 'Organisation: {{name}}', {
              name: org.name
            })
            return (
              <Tooltip key={org.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-testid={`quibo-org-tile-${org.id}`}
                    aria-label={[label, needs].filter(Boolean).join(', ')}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => onSelectOrg(org.name)}
                    className={`relative flex size-9 items-center justify-center rounded-lg border text-[12px] font-semibold tracking-[0.02em] transition-colors ${
                      isActive
                        ? 'border-[#3a3a42] bg-[#25252a] text-[#ececef]'
                        : 'border-[#232327] bg-[#1c1c20] text-[#a1a1aa] hover:bg-[#222226] hover:text-[#ececef]'
                    }`}
                  >
                    {isActive ? (
                      <span className="absolute top-2 bottom-2 -left-[9px] w-[3px] rounded-r bg-[#ececef]" />
                    ) : null}
                    <span>{org.initials}</span>
                    {needs ? (
                      <span
                        data-testid="quibo-org-badge"
                        className={`absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums ring-2 ring-tab-bar ${
                          badge === null
                            ? 'bg-muted text-muted-foreground'
                            : 'bg-status-warning text-background'
                        }`}
                      >
                        {badge ?? '–'}
                      </span>
                    ) : null}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                  {[
                    org.online
                      ? org.name
                      : t('quibo.shell.orgRail.offline', '{{name}} (offline)', { name: org.name }),
                    needs
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </TooltipContent>
              </Tooltip>
            )
          })}
          <QuiboAddOrganisationMenu actions={addActions} buttonRef={addButtonRef} />
        </div>

        <div className="mt-auto">
          <QuiboPersonalMenu
            online={online}
            settingsActive={settingsActive}
            onOpenSettings={onOpenSettings}
            onSignOut={onSignOut}
          />
        </div>
      </aside>
    </TooltipProvider>
  )
}
