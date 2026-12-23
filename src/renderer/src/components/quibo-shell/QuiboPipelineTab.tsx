import type React from 'react'
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Input } from '@/components/ui/input'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import {
  filterPipeline,
  NO_PIPELINE_FILTER,
  PIPELINE_STATUSES,
  type PipelineStatus
} from './quibo-pipeline-plugin'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'
import {
  pipelineTicketElement,
  QuiboPipelineRowView,
  type QuiboPipelineRowActions
} from './QuiboPipelineRow'
import { formatComputerName } from './QuiboTopBar'
import { usePipelineRows, type QuiboPipelineData } from './use-quibo-pipeline-rows'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboTicketDrawer } from './use-quibo-ticket-drawer'

const PAGE_SIZE = 100

export type QuiboPipelineTabProps = QuiboPipelineRowActions &
  QuiboPipelineData & {
    state: Pick<QuiboShellState, 'refreshAll'>
    drawer: QuiboTicketDrawer
  }

function statusLabel(status: PipelineStatus, t: Translate): string {
  switch (status) {
    case 'all':
      return t('quibo.shell.factory.filterAll', 'All')
    case 'running':
      return t('quibo.shell.factory.filterRunning', 'Running')
    case 'waiting':
      return t('quibo.shell.factory.filterWaiting', 'Waiting')
    case 'done':
      return t('quibo.shell.factory.filterDone', 'Done')
  }
}

export function QuiboFactoryOfflineNotice({
  entry,
  hint
}: {
  entry: QuiboPipelineComputer
  hint: string
}): React.JSX.Element {
  const t = useTranslate()
  const computer = formatComputerName(entry.name)
  return (
    <div
      role="status"
      className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs"
    >
      <div className="font-medium">
        {entry.computer.connection === 'connected'
          ? t('quibo.shell.factory.engineOffline', 'Engine offline on {{computer}}', { computer })
          : t('quibo.shell.couldNotReach', 'Could not reach {{computer}}', { computer })}
      </div>
      <div className="mt-0.5 text-muted-foreground">
        {entry.error ? `${entry.error} ` : null}
        {hint}
      </div>
    </div>
  )
}

function PipelineTable({
  rows,
  showComputer,
  selectedKey,
  ...actions
}: QuiboPipelineRowActions & {
  rows: readonly QuiboPipelineRow[]
  selectedKey: string | null
  showComputer: boolean
  onOpenTicket: (row: QuiboPipelineRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const head = 'px-3 py-2 text-left font-medium'
  return (
    <div className="shrink-0 overflow-x-auto rounded-md border border-border bg-card scrollbar-sleek">
      <table className="w-full min-w-[920px] table-fixed text-xs">
        <thead>
          <tr className="border-b border-border text-2xs text-muted-foreground">
            <th className={head}>{t('quibo.shell.factory.columnTicket', 'Ticket')}</th>
            <th className={`w-[76px] ${head}`}>{t('quibo.shell.factory.columnAgent', 'Agent')}</th>
            <th className={`w-[144px] ${head}`}>{t('quibo.shell.factory.columnPhase', 'Phase')}</th>
            <th className={`w-[84px] ${head}`}>{t('quibo.shell.factory.columnPr', 'PR')}</th>
            <th className={`w-[88px] ${head}`}>{t('quibo.shell.factory.columnCi', 'CI')}</th>
            <th className={`w-[100px] ${head}`}>
              {t('quibo.shell.factory.columnReview', 'Review')}
            </th>
            <th className={`w-[88px] ${head}`}>
              {t('quibo.shell.factory.columnMerged', 'Merged')}
            </th>
            <th className="w-[180px]">
              <span className="sr-only">{t('quibo.shell.factory.columnLinks', 'Links')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <QuiboPipelineRowView
              key={row.key}
              row={row}
              showComputer={showComputer}
              selected={row.key === selectedKey}
              {...actions}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** One row per ticket of the selected organisation, from every selected computer. */
export function QuiboPipelineTab({
  onOpenUrl,
  onOpenWorkspace,
  onOpenCloudSession,
  drawer,
  initialSearch = '',
  ...data
}: QuiboPipelineTabProps & { initialSearch?: string }): React.JSX.Element {
  const t = useTranslate()
  const [filter, setFilter] = useState({ ...NO_PIPELINE_FILTER, search: initialSearch })
  const [limit, setLimit] = useState(PAGE_SIZE)
  const { computers, rows, unknown } = usePipelineRows(data)
  const selectedKey = drawer.current?.kind === 'engine' ? drawer.current.key : null
  // The bell may open a ticket far down the list.
  useEffect(() => {
    if (selectedKey) {
      pipelineTicketElement(selectedKey)?.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedKey])
  const shown = filterPipeline(rows, filter)
  const offline = computers.filter((entry) => entry.state === 'offline')
  const loading = computers.some((entry) => entry.state === 'loading')
  const hiddenCount = Math.max(0, shown.length - limit)

  return (
    <div
      data-testid="quibo-pipeline"
      aria-busy={loading || undefined}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pt-3 pb-5 scrollbar-sleek"
    >
      <div className="flex flex-wrap items-center gap-2">
        {rows.length > 0 ? (
          <>
            <div
              role="group"
              aria-label={t('quibo.shell.factory.filterLabel', 'Filter by status')}
              className="flex gap-1"
            >
              {PIPELINE_STATUSES.map((status) => (
                <Button
                  key={status}
                  size="toolbar"
                  variant={filter.status === status ? 'secondary' : 'ghost'}
                  aria-pressed={filter.status === status}
                  onClick={() => setFilter({ ...filter, status })}
                >
                  {statusLabel(status, t)}
                </Button>
              ))}
            </div>
            <Input
              type="search"
              density="compact"
              className="w-56"
              aria-label={t('quibo.shell.factory.search', 'Search tickets')}
              placeholder={t('quibo.shell.factory.search', 'Search tickets')}
              value={filter.search}
              onChange={(event) => setFilter({ ...filter, search: event.target.value })}
            />
            <span className="text-xs text-muted-foreground">
              {t('quibo.shell.factory.count', '{{shown}} of {{total}}', {
                shown: shown.length,
                total: rows.length
              })}
            </span>
          </>
        ) : null}
        <Button
          variant="outline"
          size="toolbar"
          className="ml-auto"
          onClick={() => void data.state.refreshAll()}
        >
          <RefreshCw />
          {t('quibo.shell.refresh', 'Refresh')}
        </Button>
      </div>

      {offline.map((entry) => (
        <QuiboFactoryOfflineNotice
          key={entry.computer.id}
          entry={entry}
          hint={t('quibo.shell.factory.engineOfflineHint', 'Its tickets are not shown.')}
        />
      ))}
      {unknown > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.factory.unknownStatus',
            '{{count}} tickets have a status this version does not know, so they are not shown.',
            {
              count: unknown,
              defaultValue_one:
                '{{count}} ticket has a status this version does not know, so it is not shown.'
            }
          )}
        </p>
      ) : null}

      {shown.length > 0 ? (
        <PipelineTable
          rows={shown.slice(0, limit)}
          showComputer={computers.length > 1}
          onOpenUrl={onOpenUrl}
          onOpenWorkspace={onOpenWorkspace}
          onOpenCloudSession={onOpenCloudSession}
          selectedKey={selectedKey}
          onOpenTicket={({ key, ticketId }) =>
            drawer.open({ kind: 'engine', key, id: ticketId }, () => pipelineTicketElement(key))
          }
        />
      ) : rows.length > 0 ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {t('quibo.shell.factory.noMatches', 'No tickets match these filters')}
          <Button variant="ghost" size="xs" onClick={() => setFilter(NO_PIPELINE_FILTER)}>
            {t('quibo.shell.factory.clearFilters', 'Clear filters')}
          </Button>
        </div>
      ) : loading ? (
        <DelayedLoadingStatus label={t('quibo.shell.factory.loading', 'Loading tickets…')} />
      ) : offline.length < computers.length && unknown === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
          <div className="text-sm font-medium">
            {t('quibo.shell.factory.empty', 'No tickets in {{organisation}}', {
              organisation: data.activeOrg.name
            })}
          </div>
          <div className="max-w-md text-xs text-muted-foreground">
            {t(
              'quibo.shell.factory.emptyHint',
              'Tickets appear here once this organisation’s engine has them.'
            )}
          </div>
        </div>
      ) : null}
      {hiddenCount > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => setLimit(limit + PAGE_SIZE)}
        >
          {t('quibo.shell.cloud.showMore', 'Show {{count}} more', {
            count: Math.min(hiddenCount, PAGE_SIZE)
          })}
        </Button>
      ) : null}
    </div>
  )
}
