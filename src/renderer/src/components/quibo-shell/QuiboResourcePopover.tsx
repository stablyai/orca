import type React from 'react'
import { Trans } from 'react-i18next'
import { TriangleAlert } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import { HealthPlaceholder } from './HealthPlaceholder'
import { computerDotClass } from './quibo-computer-connection'
import { formatComputerName } from './QuiboTopBar'
import {
  hasRamPressure,
  indicatorComputer,
  STATUS_BAR_BUTTON,
  STATUS_BAR_PLAIN_TEXT
} from './quibo-resource-reading'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'

export function QuiboComputerReadings({
  health
}: {
  health: QuiboMachineHealth
}): React.JSX.Element {
  const t = useTranslate()
  const unavailable = t('quibo.shell.health.unavailable', 'Unavailable')
  const low = hasRamPressure(health)
  const rows = [
    {
      label: t('quibo.shell.health.cpu', 'CPU'),
      value: `${health.cpuPercent}%`
    },
    {
      label: t('quibo.shell.resources.ram', 'RAM'),
      low,
      value: t(
        'quibo.shell.resources.ramUsage',
        '{{used}} / {{total}} GB used · {{free}} GB ({{freePercent}}%) free',
        {
          used: health.memoryUsedGb.toFixed(1),
          total: health.memoryTotalGb.toFixed(0),
          free: health.memoryFreeGb.toFixed(1),
          freePercent: health.memoryFreePercent
        }
      )
    },
    {
      label: t('quibo.shell.health.swap', 'Swap'),
      value:
        health.swapUsedGb === undefined || health.swapTotalGb === undefined
          ? unavailable
          : t('quibo.shell.health.swapUsage', '{{used}} / {{total}} GB', {
              used: health.swapUsedGb.toFixed(1),
              total: health.swapTotalGb.toFixed(1)
            })
    },
    {
      label: t('quibo.shell.health.disk', 'Disk'),
      value:
        health.diskFreeGb === undefined
          ? unavailable
          : t('quibo.shell.health.gbFree', '{{value}} GB free', {
              value: health.diskFreeGb.toFixed(0)
            })
    }
  ]
  return (
    <>
      <span className="grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-2xs text-muted-foreground tabular-nums">
        {rows.map((row) => (
          <span key={row.label} className="contents">
            <span>{row.label}</span>
            <span className={row.low ? 'text-status-warning-text' : 'text-foreground'}>
              {row.value}
            </span>
          </span>
        ))}
      </span>
      {low ? (
        <span
          data-ram-pressure=""
          className="inline-flex items-center gap-1 rounded border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-2xs text-status-warning-text"
        >
          <TriangleAlert className="size-3 shrink-0" />
          {t('quibo.shell.resources.pressure', 'RAM pressure: pause agents or free some memory')}
        </span>
      ) : null}
    </>
  )
}

function ComputerResources({ entry }: { entry: QuiboMachineOverview }): React.JSX.Element {
  const t = useTranslate()
  const { computer, health, healthChecking } = entry
  return (
    <li
      data-testid={`quibo-computer-resources-${computer.id}`}
      className="flex flex-col items-start gap-1.5 px-2 py-1.5"
    >
      <span className="flex w-full items-center gap-2 text-xs">
        <span className={`size-2 shrink-0 rounded-full ${computerDotClass(computer.connection)}`} />
        <span className="min-w-0 truncate font-medium">
          {health ? formatComputerName(health.hostname) : computer.label}
        </span>
        {computer.isLocal ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('quibo.shell.resources.thisComputer', 'This computer')}
          </span>
        ) : null}
      </span>
      {health ? (
        <QuiboComputerReadings health={health} />
      ) : (
        <span className="text-2xs text-muted-foreground">
          {healthChecking
            ? t('quibo.shell.engine.checking', 'Checking…')
            : computer.connection === 'reconnecting'
              ? t('quibo.shell.computers.reconnecting', 'Reconnecting…')
              : computer.connection === 'connected'
                ? t('quibo.shell.resources.unread', 'Could not read its resources')
                : t('quibo.shell.resources.offline', 'Offline, so its resources are unknown')}
        </span>
      )}
    </li>
  )
}

/** The selected computer's CPU and RAM, and every computer's resources behind it. */
export function QuiboResourceIndicator({
  activeComputer,
  fleet
}: {
  activeComputer: QuiboComputerOption
  fleet: readonly QuiboMachineOverview[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const visible = useAppStoreKey('statusBarItems', (items) => items.includes('resource-usage'))
  if (!visible) {
    return null
  }
  const shown = indicatorComputer(activeComputer, fleet)
  const health = shown?.health ?? null
  const low = hasRamPressure(health)
  const title = t('quibo.shell.resources.heading', 'Resources')
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="quibo-resource-indicator"
          title={t('quibo.shell.resources.show', 'Show the resources of each computer')}
          className={`${STATUS_BAR_BUTTON} ${low ? 'text-status-warning-text' : STATUS_BAR_PLAIN_TEXT}`}
        >
          {low ? <TriangleAlert className="size-3 shrink-0" /> : null}
          {/* All Machines shows one computer's numbers, so it names it. */}
          {activeComputer.isAllMachines && shown && health ? (
            <span className="max-w-40 truncate">{formatComputerName(health.hostname)}</span>
          ) : null}
          <span className="whitespace-nowrap tabular-nums">
            {health ? (
              t('quibo.shell.resources.compact', 'CPU {{cpu}}% · RAM {{free}}% free', {
                cpu: health.cpuPercent,
                free: health.memoryFreePercent
              })
            ) : (
              <Trans
                i18n={i18n}
                defaults={t(
                  'quibo.shell.resources.compactPending',
                  'CPU and RAM <pending></pending>'
                )}
                components={{
                  pending: <HealthPlaceholder checking={shown?.healthChecking ?? false} />
                }}
              />
            )}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        aria-label={title}
        data-testid="quibo-resource-popover"
        className="flex w-[360px] max-w-[calc(100vw-1rem)] flex-col"
      >
        <div className="shrink-0 border-b border-border px-3 py-2 text-xs font-semibold">
          {title}
        </div>
        <ul className="flex max-h-[min(28rem,70vh)] flex-col gap-1 overflow-y-auto p-1.5 scrollbar-sleek">
          {fleet.map((entry) => (
            <ComputerResources key={entry.computer.id} entry={entry} />
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
