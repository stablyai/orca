import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import {
  computerDotClass,
  computerEngineLabel,
  computerEngineState
} from './quibo-computer-connection'
import type { QuiboClaudeLimits, QuiboComputerOption } from './quibo-shell-types'
import { HealthPlaceholder, WorkersPlaceholder } from './HealthPlaceholder'
import { formatComputerName } from './QuiboTopBar'

function HealthBar({
  label,
  value,
  percent
}: {
  label: string
  value: React.ReactNode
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
  healthChecking?: boolean
  /** Overrides engine-only slots so Home matches Agents badge / open sessions. */
  workerSlotsActive?: number
  workerSlotsWaiting?: number
  claudeLimits?: QuiboClaudeLimits
  onSelectMachine?: () => void
}

export function MachineHealthCard({
  computer,
  health,
  healthChecking = false,
  workerSlotsActive,
  workerSlotsWaiting,
  claudeLimits,
  onSelectMachine
}: MachineHealthCardProps): React.JSX.Element {
  const t = useTranslate()
  const engineState = computerEngineState(
    computer.connection,
    health?.engineOnline ?? false,
    healthChecking
  )
  const activeWorkers = workerSlotsActive ?? health?.workerSlotsActive ?? 0
  const waitingWorkers = workerSlotsWaiting ?? health?.workerSlotsWaiting ?? 0
  const cpuPct = health?.cpuPercent ?? 0
  const memPct = health
    ? Math.round((health.memoryUsedGb / Math.max(1, health.memoryTotalGb)) * 100)
    : 0
  const machineName = formatComputerName(health?.hostname || computer.label)
  const addressLabel =
    health?.address ??
    computer.address ??
    (computer.isLocal ? t('quibo.shell.computers.local', 'Local') : '')

  return (
    <section
      data-testid={`machine-health-card-${computer.id}`}
      className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4"
    >
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`size-2 shrink-0 rounded-full ${computerDotClass(computer.connection)}`}
          />
          {onSelectMachine ? (
            <button
              type="button"
              onClick={onSelectMachine}
              className="truncate text-left text-[13px] font-semibold text-[#ececef] transition-colors hover:text-white"
            >
              {t('quibo.shell.health.title', 'Machine health · {{machine}}', {
                machine: machineName
              })}
            </button>
          ) : (
            <h2 className="truncate text-[13px] font-semibold text-[#ececef]">
              {t('quibo.shell.health.title', 'Machine health · {{machine}}', {
                machine: machineName
              })}
            </h2>
          )}
        </div>
        <span className="shrink-0 font-mono text-[11px] text-[#6e6e77]">{addressLabel}</span>
      </div>

      <div className="flex flex-col gap-3">
        <HealthBar
          label={t('quibo.shell.health.cpu', 'CPU')}
          value={
            health ? (
              health.loadAvg1m !== undefined ? (
                t(
                  'quibo.shell.health.cpuLoad',
                  '{{percent}}% · load {{load1m}} / {{load5m}} / {{load15m}}',
                  {
                    percent: cpuPct,
                    load1m: health.loadAvg1m.toFixed(2),
                    load5m: (health.loadAvg5m ?? 0).toFixed(2),
                    load15m: (health.loadAvg15m ?? 0).toFixed(2)
                  }
                )
              ) : (
                `${cpuPct}%`
              )
            ) : (
              <HealthPlaceholder checking={healthChecking} />
            )
          }
          percent={cpuPct}
        />
        <HealthBar
          label={t('quibo.shell.health.memory', 'Memory')}
          value={
            health ? (
              t(
                'quibo.shell.health.memoryUsage',
                '{{used}} / {{total}} GB · {{freePercent}}% free',
                {
                  used: health.memoryUsedGb,
                  total: health.memoryTotalGb,
                  freePercent: health.memoryFreePercent
                }
              )
            ) : (
              <HealthPlaceholder checking={healthChecking} />
            )
          }
          percent={memPct}
        />
        {health &&
        (health.diskTotalGb !== undefined ||
          health.swapTotalGb !== undefined ||
          health.uptimeSeconds !== undefined) ? (
          <div className="grid grid-cols-3 gap-2 pt-0.5 font-mono text-[11px]">
            <div className="rounded-md border border-[#1c1c20] bg-[#0f0f12] px-2.5 py-1.5">
              <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">
                {t('quibo.shell.health.disk', 'Disk')}
              </div>
              <div className="mt-0.5 text-[#ececef]">
                {health.diskFreeGb !== undefined
                  ? t('quibo.shell.health.gbFree', '{{value}} GB free', {
                      value: health.diskFreeGb
                    })
                  : '—'}
              </div>
            </div>
            <div className="rounded-md border border-[#1c1c20] bg-[#0f0f12] px-2.5 py-1.5">
              <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">
                {t('quibo.shell.health.swap', 'Swap')}
              </div>
              <div className="mt-0.5 text-[#ececef]">
                {health.swapUsedGb !== undefined && health.swapTotalGb !== undefined
                  ? t('quibo.shell.health.swapUsage', '{{used}} / {{total}} GB', {
                      used: health.swapUsedGb,
                      total: health.swapTotalGb
                    })
                  : '—'}
              </div>
            </div>
            <div className="rounded-md border border-[#1c1c20] bg-[#0f0f12] px-2.5 py-1.5">
              <div className="text-[10px] tracking-[0.04em] text-[#6e6e77] uppercase">
                {t('quibo.shell.health.uptime', 'Uptime')}
              </div>
              <div className="mt-0.5 text-[#ececef]">
                {health.uptimeSeconds !== undefined ? formatUptime(health.uptimeSeconds) : '—'}
              </div>
            </div>
          </div>
        ) : null}
        {health?.topProcesses && health.topProcesses.length > 0 ? (
          <div className="border-t border-[#1c1c20] pt-2.5 font-mono text-[11px]">
            <div className="mb-1 text-[10px] tracking-[0.05em] text-[#6e6e77] uppercase">
              {t('quibo.shell.health.topCpu', 'Top CPU')}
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
            label={t('quibo.shell.health.claudeFiveHour', 'Claude 5h limit')}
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
            label={t('quibo.shell.health.claudeWeekly', 'Claude weekly limit')}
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
        <span data-testid="machine-health-workers">
          {health ? (
            t('quibo.shell.health.workerSlots', 'Workers: {{active}} / {{max}} slots', {
              active: activeWorkers,
              max: health.workerSlotsMax
            })
          ) : (
            <WorkersPlaceholder checking={healthChecking} />
          )}
          {health && waitingWorkers > 0 ? (
            <span className="block text-status-warning-text">
              {t('quibo.shell.agents.waitingCount', '{{count}} waiting', { count: waitingWorkers })}
            </span>
          ) : null}
        </span>
        <span>{computerEngineLabel(engineState, t)}</span>
      </div>
    </section>
  )
}
