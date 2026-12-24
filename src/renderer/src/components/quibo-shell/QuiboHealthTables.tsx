import type React from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboEngineTicket,
  QuiboRepeatedFailure
} from '../../../../shared/quibo/control-room-types'
import type { HealthRow, WaitCause, WaitingTicket } from './quibo-factory-health'
import { LOW_DISK_GB, LOW_MEMORY_PERCENT } from './quibo-health-computer-problems'
import { formatComputerName } from './QuiboTopBar'
import { NotKnown } from './QuiboUsageTable'

const PAGE_SIZE = 10
const HEAD = 'px-3 py-2 text-left font-medium'
const CELL = 'px-3 py-2 align-top'
const WARNING = 'text-status-warning-text'

export function TimeAgo({ at }: { at: string | null | undefined }): React.JSX.Element {
  const intlLocale = useIntlLocale()
  return at ? (
    <span title={new Date(at).toLocaleString(intlLocale)}>
      {formatUiRelativeTimeFromDate(at, at, intlLocale)}
    </span>
  ) : (
    <NotKnown />
  )
}

function HealthTable({
  columns,
  minWidth,
  children
}: {
  columns: readonly { label: string; className?: string }[]
  minWidth: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="shrink-0 overflow-x-auto rounded-md border border-border bg-card scrollbar-sleek">
      <table className={`w-full table-fixed text-xs ${minWidth}`}>
        <thead>
          <tr className="border-b border-border text-2xs text-muted-foreground">
            {columns.map(({ label, className = '' }) => (
              <th key={label} className={`${HEAD} ${className}`}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function ShowMore({ hidden, onShow }: { hidden: number; onShow: () => void }) {
  const t = useTranslate()
  return hidden > 0 ? (
    <Button variant="ghost" size="sm" className="self-start" onClick={onShow}>
      {t('quibo.shell.cloud.showMore', 'Show {{count}} more', { count: hidden })}
    </Button>
  ) : null
}

function TicketLink({
  ticket,
  onFindInPipeline
}: {
  ticket: QuiboEngineTicket
  onFindInPipeline: (search: string) => void
}): React.JSX.Element {
  return (
    <Button
      variant="link"
      size="inlineText"
      className="max-w-full min-w-0"
      onClick={() => onFindInPipeline(ticket.title)}
    >
      <span className="flex min-w-0 items-center gap-2 font-normal">
        <span className="shrink-0 font-mono text-muted-foreground">{ticket.cardId}</span>
        <span className="truncate text-[13px]" title={ticket.title}>
          {ticket.title}
        </span>
      </span>
    </Button>
  )
}

function connectionLabel({ reading, machine }: HealthRow, t: Translate): string {
  const online = t('quibo.shell.factoryHealth.online', 'Online')
  const offline = t('quibo.shell.computers.offline', 'Offline')
  switch (reading?.computer.connection) {
    case undefined:
      return machine?.online
        ? online
        : machine?.neverConnected
          ? t('quibo.shell.computers.notConnectedYet', 'Not connected yet')
          : offline
    case 'connected':
      return online
    case 'connecting':
      return t('quibo.shell.engine.checking', 'Checking…')
    case 'reconnecting':
      return t('quibo.shell.computers.reconnecting', 'Reconnecting…')
    case 'offline':
      return offline
  }
}

function Slots({ machine }: Pick<HealthRow, 'machine'>): React.JSX.Element {
  const t = useTranslate()
  if (!machine) {
    return <NotKnown />
  }
  if (!machine.runAgents) {
    return (
      <span className="text-muted-foreground">
        {t('quibo.shell.factoryHealth.noAgents', 'Does not run agents')}
      </span>
    )
  }
  const { used, waiting, maxConcurrent } = machine
  // An engine that stopped reporting offers no slot anyone can count on.
  if (used === null || !machine.online) {
    return <NotKnown />
  }
  const slots = maxConcurrent ? (
    <span className={`tabular-nums ${used >= maxConcurrent ? WARNING : ''}`}>
      {t('quibo.shell.factoryHealth.slots', '{{used}} of {{total}} in use', {
        used,
        total: maxConcurrent
      })}
    </span>
  ) : (
    <span className="tabular-nums">
      {t('quibo.shell.factoryHealth.slotsNoTotal', '{{used}} in use, total not known', { used })}
    </span>
  )
  return (
    <>
      {slots}
      {waiting ? (
        <div className={`mt-0.5 text-2xs tabular-nums ${WARNING}`}>
          {t('quibo.shell.agents.waitingCount', '{{count}} waiting', { count: waiting })}
        </div>
      ) : null}
    </>
  )
}

export function ComputersTable({ rows }: { rows: readonly HealthRow[] }): React.JSX.Element {
  const t = useTranslate()
  return (
    <HealthTable
      minWidth="min-w-[880px]"
      columns={[
        { label: t('quibo.shell.factoryHealth.columnComputer', 'Computer') },
        { label: t('quibo.shell.factoryHealth.columnState', 'State'), className: 'w-[208px]' },
        {
          label: t('quibo.shell.factoryHealth.columnSlots', 'Agent slots'),
          className: 'w-[132px]'
        },
        { label: t('quibo.shell.health.memory', 'Memory'), className: 'w-[180px]' },
        { label: t('quibo.shell.health.disk', 'Disk'), className: 'w-[104px]' },
        { label: t('quibo.shell.factoryHealth.columnLoad', 'Load'), className: 'w-[212px]' }
      ]}
    >
      {rows.map((row) => {
        const { key, name, reading, machine } = row
        const health = reading?.health
        // A computer that only holds a token never reports, and nothing waits for it.
        const away = reading
          ? reading.computer.connection !== 'connected'
          : machine?.runAgents && !machine.online
        const lowDisk = health?.diskFreeGb !== undefined && health.diskFreeGb < LOW_DISK_GB
        const lowMemory = health && health.memoryFreePercent <= LOW_MEMORY_PERCENT
        return (
          <tr
            key={key}
            data-testid="quibo-health-computer"
            className="border-b border-border last:border-0"
          >
            <td className={`truncate font-medium ${CELL}`} title={name}>
              {formatComputerName(name)}
            </td>
            <td className={CELL}>
              <div className={away ? WARNING : ''}>{connectionLabel(row, t)}</div>
              <div className="mt-0.5 text-2xs text-muted-foreground">
                {t('quibo.shell.factoryHealth.lastSeen', 'Last seen')}:{' '}
                <TimeAgo at={machine?.lastSeenAt} />
              </div>
            </td>
            <td className={CELL}>
              <Slots machine={machine} />
            </td>
            <td className={`tabular-nums ${CELL} ${lowMemory ? WARNING : ''}`}>
              {health ? (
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
                <NotKnown />
              )}
            </td>
            <td className={`tabular-nums ${CELL} ${lowDisk ? WARNING : ''}`}>
              {health?.diskFreeGb !== undefined ? (
                t('quibo.shell.health.gbFree', '{{value}} GB free', { value: health.diskFreeGb })
              ) : (
                <NotKnown />
              )}
            </td>
            <td className={`tabular-nums ${CELL}`}>
              {health?.loadAvg1m !== undefined ? (
                t(
                  'quibo.shell.health.cpuLoad',
                  '{{percent}}% · load {{load1m}} / {{load5m}} / {{load15m}}',
                  {
                    percent: health.cpuPercent,
                    load1m: health.loadAvg1m.toFixed(2),
                    load5m: (health.loadAvg5m ?? 0).toFixed(2),
                    load15m: (health.loadAvg15m ?? 0).toFixed(2)
                  }
                )
              ) : (
                <NotKnown />
              )}
            </td>
          </tr>
        )
      })}
    </HealthTable>
  )
}

function causeLabel(cause: WaitCause | null, t: Translate): string {
  switch (cause) {
    case 'approval':
      return t('quibo.shell.factoryHealth.causeApproval', 'Approval')
    case 'budget':
      return t('quibo.shell.factoryHealth.causeBudget', 'Budget')
    case 'computer':
      return t('quibo.shell.factoryHealth.causeComputer', 'Computer cannot take it')
    case 'no-computer':
      return t('quibo.shell.factoryHealth.causeNoComputer', 'No computer can take it')
    case 'slot':
      return t('quibo.shell.factoryHealth.causeSlot', 'No free slot')
    case 'other':
      return t('quibo.shell.factoryHealth.causeOther', 'Held by the engine')
    case null:
      return t('quibo.shell.factoryHealth.causeUnknown', 'Not known')
  }
}

export function QueueTable({
  waiting,
  onFindInPipeline
}: {
  waiting: readonly WaitingTicket<QuiboEngineTicket>[]
  onFindInPipeline: (search: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [limit, setLimit] = useState(PAGE_SIZE)
  return (
    <>
      <HealthTable
        minWidth="min-w-[720px]"
        columns={[
          { label: t('quibo.shell.factory.columnTicket', 'Ticket') },
          { label: t('quibo.shell.factoryHealth.columnCause', 'Why it waits'), className: 'w-2/5' },
          {
            label: t('quibo.shell.factoryHealth.columnCreated', 'Created'),
            className: 'w-[124px]'
          },
          {
            label: t('quibo.shell.factoryHealth.columnChanged', 'Last change'),
            className: 'w-[124px]'
          }
        ]}
      >
        {waiting.slice(0, limit).map(({ ticket, cause }) => (
          <tr
            key={ticket.id}
            data-testid="quibo-health-waiting"
            className="border-b border-border last:border-0"
          >
            <td className={CELL}>
              <TicketLink ticket={ticket} onFindInPipeline={onFindInPipeline} />
            </td>
            <td className={CELL}>
              <div className={cause ? '' : 'text-muted-foreground'}>{causeLabel(cause, t)}</div>
              {ticket.reason ? (
                <div className="mt-0.5 break-words text-muted-foreground">{ticket.reason}</div>
              ) : null}
            </td>
            <td className={CELL}>
              <TimeAgo at={ticket.createdAt} />
            </td>
            <td className={CELL}>
              <TimeAgo at={ticket.updatedAt} />
            </td>
          </tr>
        ))}
      </HealthTable>
      <ShowMore
        hidden={Math.min(waiting.length - limit, PAGE_SIZE)}
        onShow={() => setLimit(limit + PAGE_SIZE)}
      />
    </>
  )
}

function ticketState(status: string, t: Translate): string {
  switch (status) {
    case 'running':
      return t('quibo.shell.factory.filterRunning', 'Running')
    case 'done':
      return t('quibo.shell.factory.filterDone', 'Done')
    case 'needs-owner':
      return t('quibo.shell.factoryHealth.stateNeedsOwner', 'Stopped for a person')
    case 'open':
    case 'waiting':
    case 'needs-approval':
      return t('quibo.shell.factory.filterWaiting', 'Waiting')
    default:
      return status
  }
}

export function FailuresTable({
  failures,
  tickets,
  waitingIds,
  onFindInPipeline
}: {
  failures: readonly QuiboRepeatedFailure[]
  tickets: readonly QuiboEngineTicket[]
  /** Tickets whose agent still holds them and waits for a person. */
  waitingIds: ReadonlySet<string>
  onFindInPipeline: (search: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [limit, setLimit] = useState(PAGE_SIZE)
  const ticketById = new Map(tickets.map((ticket) => [ticket.id, ticket]))
  return (
    <>
      <HealthTable
        minWidth="min-w-[880px]"
        columns={[
          { label: t('quibo.shell.factory.columnTicket', 'Ticket') },
          {
            label: t('quibo.shell.factoryHealth.columnFailures', 'Failures'),
            className: 'w-[72px]'
          },
          {
            label: t('quibo.shell.factoryHealth.columnStep', 'Last step'),
            className: 'w-[96px]'
          },
          { label: t('quibo.shell.factoryHealth.columnError', 'Last error'), className: 'w-[36%]' },
          {
            label: t('quibo.shell.factoryHealth.columnLastFailed', 'Last failed'),
            className: 'w-[124px]'
          },
          { label: t('quibo.shell.factoryHealth.columnNow', 'Now'), className: 'w-[104px]' }
        ]}
      >
        {failures.slice(0, limit).map((failure) => {
          const ticket = ticketById.get(failure.ticketId)
          return (
            <tr
              key={failure.ticketId}
              data-testid="quibo-health-failure"
              className="border-b border-border last:border-0"
            >
              <td className={CELL}>
                {ticket ? (
                  <TicketLink ticket={ticket} onFindInPipeline={onFindInPipeline} />
                ) : (
                  <div className="truncate font-mono text-muted-foreground">{failure.ticketId}</div>
                )}
              </td>
              <td className={`tabular-nums ${CELL}`}>{failure.failures}</td>
              <td className={`break-words ${CELL}`}>{failure.lastStep ?? <NotKnown />}</td>
              <td className={`break-words ${CELL}`}>{failure.lastError ?? <NotKnown />}</td>
              <td className={CELL}>
                <TimeAgo at={failure.lastFailedAt} />
              </td>
              <td className={CELL}>
                {!ticket ? (
                  <NotKnown />
                ) : waitingIds.has(ticket.id) ? (
                  t('quibo.shell.agents.waiting', 'Waiting')
                ) : (
                  ticketState(ticket.status, t)
                )}
              </td>
            </tr>
          )
        })}
      </HealthTable>
      <ShowMore
        hidden={Math.min(failures.length - limit, PAGE_SIZE)}
        onShow={() => setLimit(limit + PAGE_SIZE)}
      />
    </>
  )
}
