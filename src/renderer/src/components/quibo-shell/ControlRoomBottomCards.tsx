import { formatComputerName } from './QuiboTopBar'
import type React from 'react'
import { CheckSquare, Zap } from 'lucide-react'
import type {
  QuiboEngineTicket,
  QuiboMachineHealth
} from '../../../../shared/quibo/control-room-types'
import type {
  QuiboAutomationSummary,
  QuiboClaudeLimits,
  QuiboComputerOption,
  QuiboSectionId,
  QuiboSprintCounts
} from './quibo-shell-types'

function HealthBar({
  label,
  value,
  percent
}: {
  label: string
  value: string
  percent: number
}): React.JSX.Element {
  const clamped = Math.max(0, Math.min(100, percent))
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-[12px]">
        <span className="text-[#a1a1aa]">{label}</span>
        <span className="font-mono text-[11.5px] text-[#ececef]">{value}</span>
      </div>
      <div className="h-[5px] w-full overflow-hidden rounded-full bg-[#1c1c20]">
        <div
          className="h-full rounded-full bg-[#a1a1aa] transition-all"
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  )
}

export function ControlRoomBottomCards({
  tickets,
  sprintCounts,
  notionConnected,
  automations,
  health,
  claudeLimits,
  activeComputer,
  onNavigate
}: {
  tickets: readonly QuiboEngineTicket[]
  sprintCounts?: QuiboSprintCounts | null
  notionConnected: boolean
  automations: readonly QuiboAutomationSummary[]
  health: QuiboMachineHealth | null
  claudeLimits: QuiboClaudeLimits
  activeComputer: QuiboComputerOption
  onNavigate: (section: QuiboSectionId) => void
}): React.JSX.Element {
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

  return (
    <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-3">
      <section className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
            <CheckSquare className="size-3.5 text-[#a1a1aa]" />
            <span>Sprint tasks</span>
            <span className="rounded-full border border-[#232327] bg-[#1c1c20] px-2 py-0.5 font-mono text-[11px] font-normal text-[#a1a1aa]">
              {totalTasks} total
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('tasks')}
            className="text-[11.5px] text-[#6e6e77] transition-colors hover:text-[#ececef]"
          >
            Open board →
          </button>
        </div>

        <div className="mb-3.5 flex h-[7px] w-full gap-0.5 overflow-hidden rounded-full bg-[#1c1c20]">
          <div className="h-full bg-[#f59e0b]" style={{ width: pct(inProgressCount) }} />
          <div className="h-full bg-[#a1a1aa]" style={{ width: pct(reviewCount) }} />
          <div className="h-full bg-[#52525b]" style={{ width: pct(notStartedCount) }} />
          <div className="h-full bg-[#ececef]" style={{ width: pct(doneCount) }} />
        </div>

        <div className="flex flex-col gap-2 text-[12.5px]">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-[#a1a1aa]">
              <span className="size-1.5 rounded-full bg-[#f59e0b]" /> In progress
            </span>
            <span className="font-mono font-semibold text-[#ececef]">{inProgressCount}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-[#a1a1aa]">
              <span className="size-1.5 rounded-full bg-[#a1a1aa]" /> Needs review
            </span>
            <span className="font-mono font-semibold text-[#ececef]">{reviewCount}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-[#a1a1aa]">
              <span className="size-1.5 rounded-full bg-[#71717a]" /> Not started
            </span>
            <span className="font-mono font-semibold text-[#ececef]">{notStartedCount}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-[#a1a1aa]">
              <span className="size-1.5 rounded-full bg-[#34d399]" /> Done
            </span>
            <span className="font-mono font-semibold text-[#ececef]">{doneCount}</span>
          </div>
        </div>

        <div className="mt-auto flex items-center justify-between border-t border-[#1c1c20] pt-3 text-[11px] text-[#6e6e77]">
          <span>Source: {notionConnected ? 'Notion + Engine' : 'Quibo Engine'}</span>
          <span className="font-mono">{totalTasks - doneCount} open</span>
        </div>
      </section>

      <section className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
            <Zap className="size-3.5 text-[#a1a1aa]" />
            <span>Recent automations</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('automations')}
            className="text-[11.5px] text-[#6e6e77] transition-colors hover:text-[#ececef]"
          >
            Configure →
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-2">
          {automations.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-lg border border-[#1c1c20] bg-[#101012] p-5 text-center text-[12px] text-[#6e6e77]">
              No scheduled automations on this computer yet.
            </div>
          ) : (
            automations.slice(0, 4).map((auto) => (
              <div
                key={auto.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[#1c1c20] bg-[#101012] px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] font-medium text-[#ececef]">
                    {auto.name}
                  </div>
                  <div className="truncate text-[11px] text-[#6e6e77]">{auto.subtitle}</div>
                </div>
                <span
                  className={
                    auto.active
                      ? 'size-1.5 shrink-0 rounded-full bg-[#34d399]'
                      : 'size-1.5 shrink-0 rounded-full bg-[#71717a]'
                  }
                />
              </div>
            ))
          )}
        </div>
      </section>

      <section className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
            <span className="size-[7px] rounded-full bg-[#34d399]" />
            <span>
              Machine health ·{' '}
              {health?.hostname ? formatComputerName(health.hostname) : activeComputer.label}
            </span>
          </div>
          {health?.address ? (
            <span className="font-mono text-[11px] text-[#6e6e77]">{health.address}</span>
          ) : null}
        </div>

        <div className="flex flex-col gap-3">
          <HealthBar
            label="CPU"
            value={
              health?.loadAvg1m !== undefined
                ? `${health.cpuPercent}% · load ${health.loadAvg1m.toFixed(2)} / ${(health.loadAvg5m ?? 0).toFixed(2)} / ${(health.loadAvg15m ?? 0).toFixed(2)}`
                : `${health?.cpuPercent ?? 0}%`
            }
            percent={health?.cpuPercent ?? 0}
          />
          <HealthBar
            label="Memory"
            value={
              health
                ? `${health.memoryUsedGb.toFixed(1)} / ${health.memoryTotalGb.toFixed(0)} GB · ${health.memoryFreePercent}% free`
                : 'Reading…'
            }
            percent={health ? 100 - health.memoryFreePercent : 0}
          />
          {health &&
          (health.diskFreeGb !== undefined ||
            health.swapTotalGb !== undefined ||
            health.uptimeSeconds !== undefined) ? (
            <div className="grid grid-cols-3 gap-2 pt-0.5 font-mono text-[11px]">
              <div className="rounded-md border border-[#1f1f24] bg-[#0f0f12] px-2.5 py-1.5">
                <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">Disk</div>
                <div className="mt-0.5 font-medium text-[#ececef]">
                  {health.diskFreeGb !== undefined
                    ? `${health.diskFreeGb.toFixed(0)} GB free`
                    : '—'}
                </div>
              </div>
              <div className="rounded-md border border-[#1f1f24] bg-[#0f0f12] px-2.5 py-1.5">
                <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">Swap</div>
                <div className="mt-0.5 font-medium text-[#ececef]">
                  {health.swapTotalGb !== undefined
                    ? `${(health.swapUsedGb ?? 0).toFixed(1)} / ${health.swapTotalGb.toFixed(1)} GB`
                    : '—'}
                </div>
              </div>
              <div className="rounded-md border border-[#1f1f24] bg-[#0f0f12] px-2.5 py-1.5">
                <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">Uptime</div>
                <div className="mt-0.5 font-medium text-[#ececef]">
                  {health.uptimeSeconds !== undefined
                    ? `${Math.floor(health.uptimeSeconds / 86400)}d ${Math.floor((health.uptimeSeconds % 86400) / 3600)}h`
                    : '—'}
                </div>
              </div>
            </div>
          ) : null}
          {health?.topProcesses && health.topProcesses.length > 0 ? (
            <div className="border-t border-[#1c1c20] pt-2.5 font-mono text-[11px]">
              <div className="mb-1 text-[10px] tracking-[0.05em] text-[#6e6e77] uppercase">
                Top CPU
              </div>
              <div className="flex flex-col gap-1">
                {health.topProcesses.slice(0, 3).map((proc) => (
                  <div key={proc.pid} className="flex items-center justify-between text-[#a1a1aa]">
                    <span className="truncate pr-2">{proc.command}</span>
                    <span className="shrink-0 text-[#ececef]">{proc.cpuPercent.toFixed(1)}%</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {claudeLimits.fiveHourPercent !== null ? (
            <HealthBar
              label="Claude 5h limit"
              value={
                claudeLimits.fiveHourReset
                  ? `${claudeLimits.fiveHourPercent}% · ${claudeLimits.fiveHourReset}`
                  : `${claudeLimits.fiveHourPercent}%`
              }
              percent={claudeLimits.fiveHourPercent}
            />
          ) : null}
          {claudeLimits.weeklyPercent !== null ? (
            <HealthBar
              label="Claude weekly limit"
              value={
                claudeLimits.weeklyReset
                  ? `${claudeLimits.weeklyPercent}% · ${claudeLimits.weeklyReset}`
                  : `${claudeLimits.weeklyPercent}%`
              }
              percent={claudeLimits.weeklyPercent}
            />
          ) : null}
        </div>

        <div className="mt-auto flex items-center justify-between border-t border-[#1c1c20] pt-3 font-mono text-[11px] text-[#6e6e77]">
          <span>
            Workers: {health?.workerSlotsActive ?? 0} / {health?.workerSlotsMax ?? 5} slots
          </span>
          <span>{health?.engineOnline ? 'Engine online' : 'Engine offline'}</span>
        </div>
      </section>
    </div>
  )
}
