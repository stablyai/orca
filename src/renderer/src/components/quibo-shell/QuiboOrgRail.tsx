import type React from 'react'
import { Plus, Settings } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'

type QuiboOrgRailProps = {
  orgs: readonly QuiboOrgSummary[]
  loading: boolean
  activeOrgName: string | null
  onSelectOrg: (name: string) => void
  onAddOrg: () => void
  onOpenSettings: () => void
  settingsActive: boolean
}

export function QuiboOrgRail({
  orgs,
  loading,
  activeOrgName,
  onSelectOrg,
  onAddOrg,
  onOpenSettings,
  settingsActive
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
            return (
              <Tooltip key={org.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-testid={`quibo-org-tile-${org.id}`}
                    aria-label={t('quibo.shell.orgRail.organisation', 'Organisation: {{name}}', {
                      name: org.name
                    })}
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
                    {org.needsYouCount > 0 ? (
                      <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full border-[1.5px] border-[#101012] bg-[#f59e0b] px-1 font-mono text-[9.5px] font-bold text-[#0b0b0c]">
                        {org.needsYouCount}
                      </span>
                    ) : null}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                  {org.online
                    ? org.name
                    : t('quibo.shell.orgRail.offline', '{{name}} (offline)', { name: org.name })}
                </TooltipContent>
              </Tooltip>
            )
          })}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('quibo.shell.orgRail.add', 'Add organisation')}
                onClick={onAddOrg}
                className="mt-1 flex size-9 items-center justify-center rounded-lg border border-dashed border-[#2f2f36] bg-transparent text-[#6e6e77] transition-colors hover:border-[#a1a1aa] hover:text-[#ececef]"
              >
                <Plus className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              {t('quibo.shell.orgRail.add', 'Add organisation')}
            </TooltipContent>
          </Tooltip>
        </div>

        <div className="mt-auto">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('quibo.shell.nav.settings', 'Settings')}
                onClick={onOpenSettings}
                className={`flex size-8 items-center justify-center rounded-md transition-colors ${
                  settingsActive
                    ? 'bg-[#25252a] text-[#ececef]'
                    : 'text-[#6e6e77] hover:bg-[#222226] hover:text-[#ececef]'
                }`}
              >
                <Settings className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              {t('quibo.shell.nav.settings', 'Settings')}
            </TooltipContent>
          </Tooltip>
        </div>
      </aside>
    </TooltipProvider>
  )
}
