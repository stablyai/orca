import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  getAutomationListArrowNavigationTarget,
  getAutomationListEnterNavigationTarget,
  isAutomationListArrowKey,
  shouldHandleAutomationListSearchArrowKey,
  shouldHandleAutomationListSearchEnterKey
} from '../automations/listing/automation-list-keyboard-navigation'
import {
  filterPipeline,
  NO_PIPELINE_FILTER,
  PIPELINE_STATUSES,
  type PipelineStatus
} from './quibo-pipeline-plugin'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'
import {
  QuiboPipelineEmpty,
  QuiboPipelineNotices,
  type QuiboPipelineListKind
} from './QuiboPipelineNotices'
import { pipelineTicketElement, type QuiboPipelineRowActions } from './QuiboPipelineRow'
import { QuiboPipelineTable } from './QuiboPipelineTable'
import { usePipelineRows, type QuiboPipelineData } from './use-quibo-pipeline-rows'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboTicketDrawer } from './use-quibo-ticket-drawer'

const PAGE_SIZE = 100
/** A finished ticket has no run. */
const RUN_STATUSES = PIPELINE_STATUSES.filter((status) => status !== 'done')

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

type PipelineListProps = QuiboPipelineTabProps & {
  kind: QuiboPipelineListKind
  initialSearch?: string
}

/** One row per ticket of the selected organisation, from every selected computer. */
export function QuiboPipelineTab({
  kind,
  onOpenUrl,
  onOpenWorkspace,
  onOpenCloudSession,
  drawer,
  initialSearch = '',
  ...data
}: PipelineListProps): React.JSX.Element {
  const t = useTranslate()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState({ ...NO_PIPELINE_FILTER, search: initialSearch })
  const [limit, setLimit] = useState(PAGE_SIZE)
  const { computers, rows: tickets, unknown } = usePipelineRows(data)
  const runs = useMemo(() => tickets.filter(({ run }) => run !== null), [tickets])
  const rows = kind === 'runs' ? runs : tickets
  const matching = useMemo(() => filterPipeline(rows, filter), [rows, filter])

  const selectedKey = drawer.current?.kind === 'engine' ? drawer.current.key : null
  const selectedIndex = matching.findIndex(({ key }) => key === selectedKey)
  // The bell may open a ticket far down the list, whose row takes the focus back later.
  if (selectedIndex >= limit) {
    setLimit(selectedIndex + 1)
  }
  const shown = useMemo(() => matching.slice(0, limit), [matching, limit])
  const hiddenCount = matching.length - shown.length
  const clickedKey = useRef<string | null>(null)
  const selectedListed = selectedIndex !== -1
  useEffect(() => {
    // A row the user pressed is in view already, and must not move.
    if (selectedKey && selectedListed && clickedKey.current !== selectedKey) {
      pipelineTicketElement(selectedKey)?.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedKey, selectedListed])

  const openTicket = ({ key, ticketId }: QuiboPipelineRow): void =>
    drawer.open({ kind: 'engine', key, id: ticketId }, () => pipelineTicketElement(key))

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    const list = {
      items: shown.map(({ key }) => ({ id: key, kind: 'local' as const })),
      selectedId: selectedKey,
      selectedExternalKey: null
    }
    if (isAutomationListArrowKey(event.key) && shouldHandleAutomationListSearchArrowKey(event)) {
      const target = getAutomationListArrowNavigationTarget({ ...list, key: event.key })
      if (target) {
        event.preventDefault()
        pipelineTicketElement(target.id)?.focus()
      }
    } else if (shouldHandleAutomationListSearchEnterKey(event)) {
      const target = getAutomationListEnterNavigationTarget(list)
      const row = shown.find(({ key }) => key === target?.id)
      if (row) {
        event.preventDefault()
        clickedKey.current = null
        openTicket(row)
      }
    }
  }

  return (
    <div
      ref={scrollRef}
      tabIndex={-1}
      data-testid="quibo-pipeline"
      aria-busy={computers.some(({ state }) => state === 'loading') || undefined}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pt-3 pb-5 outline-none scrollbar-sleek"
    >
      <div className="flex flex-wrap items-center gap-2">
        {rows.length > 0 ? (
          <>
            <div
              role="group"
              aria-label={t('quibo.shell.factory.filterLabel', 'Filter by status')}
              className="flex gap-1"
            >
              {(kind === 'runs' ? RUN_STATUSES : PIPELINE_STATUSES).map((status) => (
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
              onKeyDown={onSearchKeyDown}
            />
            <span className="text-xs text-muted-foreground">
              {t('quibo.shell.factory.count', '{{shown}} of {{total}}', {
                shown: matching.length,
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

      <p className="text-xs text-muted-foreground">
        {kind === 'runs'
          ? t(
              'quibo.shell.factory.runsHint',
              'Tickets an agent holds now. Run age counts from when the agent took the ticket.'
            )
          : t(
              'quibo.shell.factory.boardHint',
              'All tickets, by phase. Age counts from when the ticket was created.'
            )}
      </p>
      <QuiboPipelineNotices kind={kind} computers={computers} unknown={unknown} />

      {shown.length > 0 ? (
        <QuiboPipelineTable
          kind={kind}
          rows={shown}
          showComputer={computers.length > 1}
          selectedKey={selectedKey}
          fallbackFocusRef={scrollRef}
          onOpenUrl={onOpenUrl}
          onOpenWorkspace={onOpenWorkspace}
          onOpenCloudSession={onOpenCloudSession}
          onOpenTicket={(row) => {
            clickedKey.current = row.key
            openTicket(row)
          }}
        />
      ) : (
        <QuiboPipelineEmpty
          kind={kind}
          computers={computers}
          rows={rows}
          runs={runs}
          unknown={unknown}
          organisation={data.activeOrg.name}
          onClearFilters={() => setFilter(NO_PIPELINE_FILTER)}
        />
      )}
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
