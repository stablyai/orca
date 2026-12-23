import type React from 'react'
import { CheckSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import { MachineHealthCard } from './MachineHealthCard'
import { QuiboHomeAutomations } from './QuiboHomeAutomations'
import type { QuiboComputerAgents } from './quibo-computer-agents'
import type {
  QuiboClaudeLimits,
  QuiboComputerOption,
  QuiboMachineOverview,
  QuiboSectionId,
  QuiboSprintCounts
} from './quibo-shell-types'
import type { QuiboOrgAutomations } from './use-quibo-org-automations'

const UNKNOWN = '–'

export function ControlRoomBottomCards({
  sprintCounts,
  tasksRead,
  automations,
  health,
  healthChecking,
  orgName,
  agents,
  claudeLimits,
  activeComputer,
  fleet,
  onSelectComputer,
  onNavigate
}: {
  sprintCounts: QuiboSprintCounts
  /** False when the organisation's tickets are not known, so no count is shown. */
  tasksRead: boolean
  automations: QuiboOrgAutomations
  health: QuiboMachineHealth | null
  healthChecking?: boolean
  orgName: string | null
  agents: ReadonlyMap<string, QuiboComputerAgents>
  claudeLimits: QuiboClaudeLimits
  activeComputer: QuiboComputerOption
  fleet?: readonly QuiboMachineOverview[]
  onSelectComputer?: (hostId: string) => void
  onNavigate: (section: QuiboSectionId) => void
}): React.JSX.Element {
  const t = useTranslate()
  const {
    inProgress: inProgressCount,
    review: reviewCount,
    notStarted: notStartedCount,
    done: doneCount,
    total: totalTasks
  } = sprintCounts
  const pct = (n: number): string =>
    totalTasks > 0 ? `${Math.round((n / totalTasks) * 100)}%` : '0%'

  const count = (n: number): React.ReactNode => (tasksRead ? n : UNKNOWN)

  const showFleetHealthGrid = (fleet?.length ?? 0) > 1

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
                {tasksRead
                  ? t('quibo.shell.home.totalTasks', '{{count}} total', { count: totalTasks })
                  : UNKNOWN}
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
              <span className="font-mono text-[12px] text-[#ececef]">{count(inProgressCount)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[#a1a1aa]">
                <span className="size-1.5 rounded-full bg-[#60a5fa]" />
                {t('quibo.shell.home.needsReview', 'Needs review')}
              </span>
              <span className="font-mono text-[12px] text-[#ececef]">{count(reviewCount)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[#a1a1aa]">
                <span className="size-1.5 rounded-full bg-[#6e6e77]" />
                {t('quibo.shell.home.notStarted', 'Not started')}
              </span>
              <span className="font-mono text-[12px] text-[#ececef]">{count(notStartedCount)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[#a1a1aa]">
                <span className="size-1.5 rounded-full bg-[#34d399]" />
                {t('quibo.shell.home.done', 'Done')}
              </span>
              <span className="font-mono text-[12px] text-[#ececef]">{count(doneCount)}</span>
            </div>
          </div>

          <div className="mt-auto flex items-center justify-between border-t border-[#1c1c20] pt-3 font-mono text-[11px] text-[#6e6e77]">
            <span>
              {sprintCounts.fromNotion
                ? sprintCounts.fromEngine
                  ? t('quibo.shell.home.sourceBoth', 'Sources: Notion, Quibo Engine')
                  : t('quibo.shell.home.sourceNotion', 'Source: Notion')
                : t('quibo.shell.home.sourceEngine', 'Source: Quibo Engine')}
            </span>
            <span>
              {tasksRead
                ? t('quibo.shell.home.openTasks', '{{count}} open', { count: sprintCounts.open })
                : null}
            </span>
          </div>
        </section>

        <QuiboHomeAutomations
          automations={automations}
          orgName={orgName}
          onConfigure={() => onNavigate('automations')}
        />

        {!showFleetHealthGrid ? (
          <MachineHealthCard
            computer={activeComputer}
            health={health}
            healthChecking={healthChecking}
            orgName={orgName}
            agents={agents.get(activeComputer.id)}
            claudeLimits={claudeLimits}
          />
        ) : null}
      </div>

      {showFleetHealthGrid && fleet ? (
        <div
          data-testid="all-machines-health-grid"
          className="grid grid-cols-1 gap-3.5 lg:grid-cols-2"
        >
          {fleet.map((entry) => (
            <MachineHealthCard
              key={entry.computer.id}
              computer={entry.computer}
              health={entry.health}
              healthChecking={entry.healthChecking}
              orgName={orgName}
              agents={agents.get(entry.computer.id)}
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
