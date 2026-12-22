import type React from 'react'
import { CheckSquare, Zap } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  QuiboEngineTicket,
  QuiboMachineHealth
} from '../../../../shared/quibo/control-room-types'
import { MachineHealthCard } from './MachineHealthCard'
import type {
  QuiboAutomationSummary,
  QuiboClaudeLimits,
  QuiboComputerOption,
  QuiboMachineOverview,
  QuiboSectionId,
  QuiboSprintCounts
} from './quibo-shell-types'

export function ControlRoomBottomCards({
  tickets,
  sprintCounts,
  notionConnected,
  automations,
  health,
  healthChecking,
  workerSlotsActive,
  workerSlotsWaiting,
  claudeLimits,
  activeComputer,
  fleet,
  onSelectComputer,
  onNavigate
}: {
  tickets: readonly QuiboEngineTicket[]
  sprintCounts?: QuiboSprintCounts | null
  notionConnected: boolean
  automations: readonly QuiboAutomationSummary[]
  health: QuiboMachineHealth | null
  healthChecking?: boolean
  workerSlotsActive?: number
  workerSlotsWaiting?: number
  claudeLimits: QuiboClaudeLimits
  activeComputer: QuiboComputerOption
  fleet?: readonly QuiboMachineOverview[]
  onSelectComputer?: (hostId: string) => void
  onNavigate: (section: QuiboSectionId) => void
}): React.JSX.Element {
  const t = useTranslate()
  const inProgressCount =
    sprintCounts?.inProgress ??
    tickets.filter((t) => t.status === 'running' || t.status === 'stopping').length
  const reviewCount =
    sprintCounts?.review ??
    tickets.filter((t) => t.status === 'needs-approval' || t.status === 'needs-owner').length
  const notStartedCount =
    sprintCounts?.notStarted ??
    tickets.filter((t) => t.status === 'open' || t.status === 'waiting').length
  const doneCount = sprintCounts?.done ?? tickets.filter((t) => t.status === 'done').length
  const totalTasks = sprintCounts?.total ?? tickets.length
  const pct = (n: number): string =>
    totalTasks > 0 ? `${Math.round((n / totalTasks) * 100)}%` : '0%'

  const showFleetHealthGrid = Boolean(activeComputer.isAllMachines && fleet && fleet.length > 0)

  return (
    <div className="flex flex-col gap-3.5">
      <div
        className={
          showFleetHealthGrid
            ? 'grid grid-cols-1 gap-3.5 lg:grid-cols-2'
            : 'grid grid-cols-1 gap-3.5 lg:grid-cols-3'
        }
      >
        <section className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
              <CheckSquare className="size-3.5 text-[#a1a1aa]" />
              <span>{t('quibo.shell.home.sprintTasks', 'Sprint tasks')}</span>
              <span className="rounded-full border border-[#232327] bg-[#1c1c20] px-2 py-0.5 font-mono text-[11px] font-normal text-[#a1a1aa]">
                {t('quibo.shell.home.totalTasks', '{{count}} total', { count: totalTasks })}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="text-[11.5px] text-[#a1a1aa] transition-colors hover:text-[#ececef]"
            >
              {t('quibo.shell.home.openBoard', 'Open board →')}
            </button>
          </div>

          <div className="mb-3.5 flex h-1.5 overflow-hidden rounded-full bg-[#1c1c20]">
            <div className="bg-[#34d399]" style={{ width: pct(doneCount) }} />
            <div className="bg-[#fbbf24]" style={{ width: pct(inProgressCount) }} />
            <div className="bg-[#60a5fa]" style={{ width: pct(reviewCount) }} />
            <div className="bg-[#3f3f46]" style={{ width: pct(notStartedCount) }} />
          </div>

          <div className="flex flex-col gap-2 text-[12.5px]">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[#a1a1aa]">
                <span className="size-1.5 rounded-full bg-[#fbbf24]" />
                {t('quibo.shell.home.inProgress', 'In progress')}
              </span>
              <span className="font-mono text-[12px] text-[#ececef]">{inProgressCount}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[#a1a1aa]">
                <span className="size-1.5 rounded-full bg-[#60a5fa]" />
                {t('quibo.shell.home.needsReview', 'Needs review')}
              </span>
              <span className="font-mono text-[12px] text-[#ececef]">{reviewCount}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[#a1a1aa]">
                <span className="size-1.5 rounded-full bg-[#6e6e77]" />
                {t('quibo.shell.home.notStarted', 'Not started')}
              </span>
              <span className="font-mono text-[12px] text-[#ececef]">{notStartedCount}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[#a1a1aa]">
                <span className="size-1.5 rounded-full bg-[#34d399]" />
                {t('quibo.shell.home.done', 'Done')}
              </span>
              <span className="font-mono text-[12px] text-[#ececef]">{doneCount}</span>
            </div>
          </div>

          <div className="mt-auto flex items-center justify-between border-t border-[#1c1c20] pt-3 font-mono text-[11px] text-[#6e6e77]">
            <span>
              {notionConnected
                ? t('quibo.shell.home.sourceNotion', 'Source: Notion')
                : t('quibo.shell.home.sourceEngine', 'Source: Quibo Engine')}
            </span>
            <span>
              {t('quibo.shell.home.openTasks', '{{count}} open', { count: totalTasks - doneCount })}
            </span>
          </div>
        </section>

        <section className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
              <Zap className="size-3.5 text-[#a1a1aa]" />
              <span>{t('quibo.shell.home.recentAutomations', 'Recent automations')}</span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('automations')}
              className="text-[11.5px] text-[#a1a1aa] transition-colors hover:text-[#ececef]"
            >
              {t('quibo.shell.home.configure', 'Configure →')}
            </button>
          </div>
          {automations.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-md border border-[#1c1c20] bg-[#101012] p-5 text-center text-[12px] text-[#6e6e77]">
              {t(
                'quibo.shell.home.noAutomations',
                'No scheduled automations on this computer yet.'
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {automations.slice(0, 4).map((auto) => (
                <div
                  key={auto.id}
                  className="flex items-center justify-between rounded-md border border-[#1c1c20] bg-[#101012] px-3 py-2 text-[12px]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={
                        auto.active
                          ? 'size-1.5 shrink-0 rounded-full bg-[#34d399]'
                          : 'size-1.5 shrink-0 rounded-full bg-[#71717a]'
                      }
                    />
                    <span className="truncate text-[#ececef]">{auto.name}</span>
                  </div>
                  <span className="ml-2 shrink-0 font-mono text-[11px] text-[#6e6e77]">
                    {auto.subtitle}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {!showFleetHealthGrid ? (
          <MachineHealthCard
            computer={activeComputer}
            health={health}
            healthChecking={healthChecking}
            workerSlotsActive={workerSlotsActive}
            workerSlotsWaiting={workerSlotsWaiting}
            claudeLimits={claudeLimits}
          />
        ) : null}
      </div>

      {showFleetHealthGrid && fleet ? (
        <div
          data-testid="all-machines-health-grid"
          className={
            fleet.length > 1
              ? 'grid grid-cols-1 gap-3.5 lg:grid-cols-2'
              : 'grid grid-cols-1 gap-3.5'
          }
        >
          {fleet.map((entry) => (
            <MachineHealthCard
              key={entry.computer.id}
              computer={entry.computer}
              health={entry.health}
              healthChecking={entry.healthChecking}
              claudeLimits={entry.claudeLimits}
              onSelectMachine={
                onSelectComputer ? () => onSelectComputer(entry.computer.id) : undefined
              }
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
