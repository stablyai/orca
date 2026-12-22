import type React from 'react'
import { useState } from 'react'
import { Trans } from 'react-i18next'
import { Check, ChevronUp, TriangleAlert } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import { HealthPlaceholder } from './HealthPlaceholder'
import { computerDotClass } from './quibo-computer-connection'
import { formatComputerName } from './QuiboTopBar'
import { hasRamPressure, indicatorComputer } from './quibo-resource-reading'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'

export type QuiboResourceProps = {
  computers: readonly QuiboComputerOption[]
  activeComputer: QuiboComputerOption
  fleet: readonly QuiboMachineOverview[]
  onSelectComputer: (id: string) => void
  onOpenRemoteHosts: () => void
}

const BAR_BUTTON =
  'inline-flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent'
const PLAIN_TEXT = 'hover:text-foreground data-[state=open]:text-foreground'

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

function ComputerRow({
  computer,
  entry,
  selected,
  onSelect
}: {
  computer: QuiboComputerOption
  /** Null for All Machines, which has no readings of its own. */
  entry: QuiboMachineOverview | null
  selected: boolean
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = entry?.health ? formatComputerName(entry.health.hostname) : null
  return (
    <button
      type="button"
      data-testid={`quibo-computer-option-${computer.id}`}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
      className="flex w-full flex-col items-start gap-1.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="flex w-full items-center gap-2 text-xs">
        <span className={`size-2 shrink-0 rounded-full ${computerDotClass(computer.connection)}`} />
        <span className="min-w-0 truncate font-medium">{computer.label}</span>
        <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
          {[host === formatComputerName(computer.label) ? null : host, computer.subtitle]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {selected ? <Check className="size-3.5 shrink-0" /> : null}
      </span>
      {entry === null ? null : entry.health ? (
        <QuiboComputerReadings health={entry.health} />
      ) : (
        <span className="text-2xs text-muted-foreground">
          {entry.healthChecking
            ? t('quibo.shell.engine.checking', 'Checking…')
            : computer.connection === 'reconnecting'
              ? t('quibo.shell.computers.reconnecting', 'Reconnecting…')
              : computer.connection === 'connected'
                ? t('quibo.shell.resources.unread', 'Could not read its resources')
                : t('quibo.shell.resources.offline', 'Offline, so its resources are unknown')}
        </span>
      )}
    </button>
  )
}

function ResourcePopover({
  trigger,
  computers,
  activeComputer,
  fleet,
  onSelectComputer,
  onOpenRemoteHosts
}: QuiboResourceProps & { trigger: React.JSX.Element }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        aria-label={t('quibo.shell.resources.title', 'Computers and resources')}
        data-testid="quibo-resource-popover"
        className="flex w-[360px] max-w-[calc(100vw-1rem)] flex-col"
      >
        <div className="shrink-0 border-b border-border px-3 py-2 text-xs font-semibold">
          {t('quibo.shell.resources.title', 'Computers and resources')}
        </div>
        <div className="flex max-h-[min(28rem,70vh)] flex-col gap-1 overflow-y-auto p-1.5 scrollbar-sleek">
          {computers.map((computer) => (
            <ComputerRow
              key={computer.id}
              computer={computer}
              entry={fleet.find((entry) => entry.computer.id === computer.id) ?? null}
              selected={computer.id === activeComputer.id}
              onSelect={() => {
                setOpen(false)
                onSelectComputer(computer.id)
              }}
            />
          ))}
        </div>
        <div className="shrink-0 border-t border-border p-1.5">
          <button
            type="button"
            data-testid="quibo-resource-remote-hosts"
            onClick={() => {
              setOpen(false)
              onOpenRemoteHosts()
            }}
            className="w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('quibo.shell.resources.remoteHosts', 'Remote hosts settings…')}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** The selected computer's resources and its name; each opens the same list of computers. */
export function QuiboResourceControls(props: QuiboResourceProps): React.JSX.Element {
  const t = useTranslate()
  const { activeComputer, fleet } = props
  const showResources = useAppStoreKey('statusBarItems', (items) =>
    items.includes('resource-usage')
  )
  const shown = indicatorComputer(activeComputer, fleet)
  const health = shown?.health ?? null
  const selected = fleet.find(({ computer }) => computer.id === activeComputer.id)
  const low = hasRamPressure(health)
  const name = activeComputer.isAllMachines
    ? activeComputer.label
    : formatComputerName(selected?.health?.hostname || activeComputer.label)
  const where =
    activeComputer.isAllMachines || activeComputer.isLocal || !activeComputer.address
      ? activeComputer.subtitle
      : activeComputer.address
  const open = t('quibo.shell.resources.open', 'Show computers and resources')
  return (
    <>
      {showResources ? (
        <ResourcePopover
          {...props}
          trigger={
            <button
              type="button"
              data-testid="quibo-resource-indicator"
              title={open}
              className={`${BAR_BUTTON} ${low ? 'text-status-warning-text' : PLAIN_TEXT}`}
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
          }
        />
      ) : null}
      <ResourcePopover
        {...props}
        trigger={
          <button
            type="button"
            data-testid="quibo-computer-switcher"
            title={open}
            className={`${BAR_BUTTON} ${PLAIN_TEXT}`}
          >
            <span
              className={`size-1.5 shrink-0 rounded-full ${computerDotClass(activeComputer.connection)}`}
            />
            <span className="max-w-72 truncate">
              {name} · {where}
            </span>
            <ChevronUp className="size-3 shrink-0" />
          </button>
        }
      />
    </>
  )
}
