import React from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { SidebarOfficeRow, OfficeTile } from './SidebarOfficeRow'
import { SidebarOfficeSplit } from './SidebarOfficeSplit'
import type { SidebarSectionId } from '../../../../shared/sidebar-section-order'

export const OFFICE_SECTION_GROUP_KEY = 'office-section'

/**
 * The sidebar's Office section in its saved place, or null where it does not show: in the agents
 * view, or when Settings hides it.
 */
export function useSidebarOfficeSection(
  agentsView: boolean,
  sectionOrder: readonly SidebarSectionId[]
): React.JSX.Element | null {
  const shown = useAppStore((s) => s.settings?.showOfficeSection !== false)
  return !agentsView && shown ? (
    <SidebarOfficeSection
      key="office"
      projectsBelow={sectionOrder.indexOf('office') < sectionOrder.indexOf('projects')}
    />
  ) : null
}

/** Folded, the section keeps one tile per office in its header, each opening that office. */
const FOLDED_PREVIEW_LIMIT = 6

/** The sidebar's Office section: a section of its own like Bots, above Projects. */
export function SidebarOfficeSection({
  projectsBelow
}: {
  projectsBelow: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const offices = useAppStore((s) => s.offices)
  const collapsed = useAppStore((s) => s.collapsedGroups.has(OFFICE_SECTION_GROUP_KEY))
  const toggleCollapsedGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const setOfficeDialog = useAppStore((s) => s.setOfficeDialog)
  const openOffice = useAppStore((s) => s.openOffice)
  const newLabel = t('office.section.new', 'New office')
  const collapseLabel = collapsed
    ? t('office.section.expand', 'Expand Office')
    : t('office.section.collapse', 'Collapse Office')
  const toggle = (): void => toggleCollapsedGroup(OFFICE_SECTION_GROUP_KEY)
  const newOffice = (): void => setOfficeDialog({ officeId: null })

  return (
    <SidebarOfficeSplit projectsBelow={projectsBelow} collapsed={collapsed}>
      <SidebarSectionHeader
        title={t('office.section.title', 'Office')}
        sectionId="office"
        reorderable
        fold={{
          collapsed,
          label: t('office.section.summary', '{{action}}, {{count}} offices', {
            action: collapseLabel,
            count: offices.length,
            defaultValue_one: '{{action}}, {{count}} office'
          }),
          tooltip: collapseLabel,
          onToggle: toggle
        }}
        summary={
          collapsed && offices.length > 0 ? (
            <span className="relative z-10 flex min-w-0 items-center gap-0.5">
              {offices.slice(0, FOLDED_PREVIEW_LIMIT).map((office) => (
                <Tooltip key={office.id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className="rounded-[5px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
                      aria-label={office.name}
                      onClick={() => openOffice(office.id)}
                    >
                      <OfficeTile />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6}>
                    {office.name}
                  </TooltipContent>
                </Tooltip>
              ))}
            </span>
          ) : null
        }
        actions={
          collapsed ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="shrink-0"
                  aria-label={newLabel}
                  onClick={newOffice}
                >
                  <Plus className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {newLabel}
              </TooltipContent>
            </Tooltip>
          )
        }
      />
      {collapsed ? null : offices.length === 0 ? (
        <SidebarOfficeEmptyState onNewOffice={newOffice} />
      ) : (
        <div
          role="list"
          className="relative flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-y-contain px-1 pb-1 scrollbar-sleek"
        >
          {offices.map((office) => (
            <SidebarOfficeRow key={office.id} office={office} />
          ))}
        </div>
      )}
    </SidebarOfficeSplit>
  )
}

const EMPTY_STATE_AGENTS = ['claude', 'codex', 'antigravity'] as const

/** The Office section before the first office: a raised card like the Bots section's. */
function SidebarOfficeEmptyState({ onNewOffice }: { onNewOffice: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mx-2 rounded-[10px] bg-(--office-card) p-3 shadow-xs ring-1 ring-foreground/[0.08] ring-inset [--office-card:var(--background)] dark:shadow-none dark:ring-foreground/10 dark:[--office-card:color-mix(in_srgb,var(--foreground)_7%,var(--sidebar))]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="flex shrink-0 -space-x-1" aria-hidden="true">
          {EMPTY_STATE_AGENTS.map((agent) => (
            <span
              key={agent}
              className="flex size-5 items-center justify-center rounded-[5px] bg-background ring-2 ring-(--office-card)"
            >
              <AgentTypeIcon agentType={agent} size={12} />
            </span>
          ))}
        </span>
        <div className="max-w-full grow basis-16 text-[13px] leading-tight font-semibold break-words text-foreground">
          {t('office.section.emptyCardTitle', 'Your agents, one chat')}
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        <Button type="button" size="xs" onClick={onNewOffice}>
          <Plus />
          {t('office.section.new', 'New office')}
        </Button>
      </div>
    </div>
  )
}
