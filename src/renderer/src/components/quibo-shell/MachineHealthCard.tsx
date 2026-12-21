import type React from 'react'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import type { QuiboClaudeLimits, QuiboComputerOption } from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'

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
  const tone = clamped >= 85 ? 'bg-[#fbbf24]' : 'bg-[#a1a1aa]'
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between text-[12px]">
        <span className="text-[#a1a1aa]">{label}</span>
        <span className="font-mono text-[11.5px] text-[#ececef]">{value}</span>
      </div>
      <div className="h-[5px] overflow-hidden rounded-full bg-[#1c1c20]">
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${clamped}%` }} />
      </div>
    </div>
  )
}

function formatUptime(seconds: number): string {
  const totalMinutes = Math.max(0, Math.floor(seconds / 60))
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const mins = totalMinutes % 60
  if (days > 0) {
    return `${days}d ${hours}h`
  }
  if (hours > 0) {
    return `${hours}h ${mins}m`
  }
  return `${mins}m`
}

export type MachineHealthCardProps = {
  computer: QuiboComputerOption
  health: QuiboMachineHealth | null
  claudeLimits?: QuiboClaudeLimits
  onSelectMachine?: () => void
}

export function MachineHealthCard({
  computer,
  health,
  claudeLimits,
  onSelectMachine
}: MachineHealthCardProps): React.JSX.Element {
  const cpuPct = health?.cpuPercent ?? 0
  const memPct = health
    ? Math.round((health.memoryUsedGb / Math.max(1, health.memoryTotalGb)) * 100)
    : 0
  const machineName = formatComputerName(health?.hostname || computer.label)
  const addressLabel = health?.address ?? computer.address ?? (computer.isLocal ? 'Local' : '')

  return (
    <section
      data-testid={`machine-health-card-${computer.id}`}
      className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4"
    >
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={
              health?.engineOnline || computer.online
                ? 'size-2 shrink-0 rounded-full bg-[#34d399]'
                : 'size-2 shrink-0 rounded-full bg-[#71717a]'
            }
          />
          {onSelectMachine ? (
            <button
              type="button"
              onClick={onSelectMachine}
              className="truncate text-left text-[13px] font-semibold text-[#ececef] transition-colors hover:text-white"
            >
              Machine health · {machineName}
            </button>
          ) : (
            <h2 className="truncate text-[13px] font-semibold text-[#ececef]">
              Machine health · {machineName}
            </h2>
          )}
        </div>
        <span className="shrink-0 font-mono text-[11px] text-[#6e6e77]">{addressLabel}</span>
      </div>

      <div className="flex flex-col gap-3">
        <HealthBar
          label="CPU"
          value={
            health
              ? health.loadAvg1m !== undefined
                ? `${cpuPct}% · load ${health.loadAvg1m.toFixed(2)} / ${(health.loadAvg5m ?? 0).toFixed(2)} / ${(health.loadAvg15m ?? 0).toFixed(2)}`
                : `${cpuPct}%`
              : '—'
          }
          percent={cpuPct}
        />
        <HealthBar
          label="Memory"
          value={
            health
              ? `${health.memoryUsedGb} / ${health.memoryTotalGb} GB · ${health.memoryFreePercent}% free`
              : '—'
          }
          percent={memPct}
        />
        {health &&
        (health.diskTotalGb !== undefined ||
          health.swapTotalGb !== undefined ||
          health.uptimeSeconds !== undefined) ? (
          <div className="grid grid-cols-3 gap-2 pt-0.5 font-mono text-[11px]">
            <div className="rounded-md border border-[#1c1c20] bg-[#0f0f12] px-2.5 py-1.5">
              <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">Disk</div>
              <div className="mt-0.5 text-[#ececef]">
                {health.diskFreeGb !== undefined ? `${health.diskFreeGb} GB free` : '—'}
              </div>
            </div>
            <div className="rounded-md border border-[#1c1c20] bg-[#0f0f12] px-2.5 py-1.5">
              <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">Swap</div>
              <div className="mt-0.5 text-[#ececef]">
                {health.swapUsedGb !== undefined && health.swapTotalGb !== undefined
                  ? `${health.swapUsedGb} / ${health.swapTotalGb} GB`
                  : '—'}
              </div>
            </div>
            <div className="rounded-md border border-[#1c1c20] bg-[#0f0f12] px-2.5 py-1.5">
              <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">Uptime</div>
              <div className="mt-0.5 text-[#ececef]">
                {health.uptimeSeconds !== undefined ? formatUptime(health.uptimeSeconds) : '—'}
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
        {claudeLimits && claudeLimits.fiveHourPercent !== null ? (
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
        {claudeLimits && claudeLimits.weeklyPercent !== null ? (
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
  )
}
