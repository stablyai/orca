import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import {
  getAutomationListArrowNavigationTarget,
  getAutomationListEnterNavigationTarget,
  isAutomationListArrowKey,
  shouldHandleAutomationListSearchArrowKey,
  shouldHandleAutomationListSearchEnterKey
} from '../automations/listing/automation-list-keyboard-navigation'
import { filterPipeline, NO_PIPELINE_FILTER } from './quibo-pipeline-plugin'
import {
  countPipelineGroups,
  PIPELINE_GROUPS,
  type PipelineGroupFilter
} from './quibo-pipeline-status'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'
import { countTicketKinds, isHidden, NOTHING_HIDDEN } from './quibo-ticket-visibility'
import { pipelineGroupLabel } from './QuiboPipelineCells'
import {
  QuiboPipelineEmpty,
  QuiboPipelineNotices,
  type QuiboPipelineListKind
} from './QuiboPipelineNotices'
import { QuiboPipelineStuckBanner } from './QuiboPipelineStuckBanner'
import { pipelineTicketElement, type QuiboPipelineRowActions } from './QuiboPipelineRow'
import { QuiboPipelineTable } from './QuiboPipelineTable'
import { QuiboTicketFilter } from './QuiboTicketFilter'
import { useQuiboHiddenTickets } from './use-quibo-hidden-tickets'
import { usePipelineRows, type QuiboPipelineData } from './use-quibo-pipeline-rows'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboTicketDrawer } from './use-quibo-ticket-drawer'

const PAGE_SIZE = 100
const NO_FILTER: { group: PipelineGroupFilter; search: string } = { group: 'all', search: '' }

export type QuiboPipelineTabProps = QuiboPipelineRowActions &
  QuiboPipelineData & {
    state: Pick<QuiboShellState, 'refreshAll'>
    drawer: QuiboTicketDrawer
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
  const [filter, setFilter] = useState({ ...NO_FILTER, search: initialSearch })
  const [limit, setLimit] = useState(PAGE_SIZE)
  const { computers, rows: tickets, unknown } = usePipelineRows(data)
  const runs = useMemo(() => tickets.filter(({ run }) => run !== null), [tickets])
  const rows = kind === 'runs' ? runs : tickets
  const found = useMemo(
    () => filterPipeline(rows, { ...NO_PIPELINE_FILTER, search: filter.search }),
    [rows, filter.search]
  )
  const [hidden, setHidden] = useQuiboHiddenTickets(data.activeOrg)
  // Whoever picks a group asked for all of it, and an agent's run is never hidden.
  const listed = useMemo(
    () => (kind === 'runs' ? found : found.filter((row) => !isHidden(row.kind, hidden))),
    [kind, found, hidden]
  )
  const matching = useMemo(
    () => (filter.group === 'all' ? listed : found.filter(({ group }) => group === filter.group)),
    [found, listed, filter.group]
  )
  const counts = useMemo(
    () => ({ ...countPipelineGroups(found), all: listed.length }),
    [found, listed]
  )
  const kindCounts = useMemo(() => countTicketKinds(found.map((row) => row.kind)), [found])
  const stuck = useMemo(() => rows.filter(({ group }) => group === 'stuck'), [rows])
  // Merged work has no run, but an agent can still hold its ticket.
  const groups = PIPELINE_GROUPS.filter(
    (group) => kind === 'board' || group !== 'merged' || counts.merged > 0 || filter.group === group
  )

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

  const openTicket = ({ key, ticketId }: QuiboPipelineRow, opener?: HTMLElement): void =>
    drawer.open(
      { kind: 'engine', key, id: ticketId },
      () => pipelineTicketElement(key) ?? opener ?? null
    )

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
              className="flex flex-wrap gap-1"
            >
              {(['all', ...groups] as const).map((group) => (
                <Button
                  key={group}
                  size="toolbar"
                  variant={filter.group === group ? 'secondary' : 'outline'}
                  aria-pressed={filter.group === group}
                  onClick={() => setFilter({ ...filter, group })}
                >
                  {pipelineGroupLabel(group, t)}
                  <span className="text-muted-foreground tabular-nums">{counts[group]}</span>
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
            {kind === 'board' ? (
              <QuiboTicketFilter counts={kindCounts} hidden={hidden} onChange={setHidden} />
            ) : null}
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
              'Tickets by phase. Age counts from when the ticket was created.'
            )}
      </p>
      <QuiboPipelineNotices kind={kind} computers={computers} unknown={unknown} />
      <QuiboPipelineStuckBanner
        rows={stuck}
        showComputer={computers.length > 1}
        onOpenTicket={(row, opener) => {
          clickedKey.current = null
          openTicket(row, opener)
        }}
        onShowAll={() => setFilter({ group: 'stuck', search: '' })}
      />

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
          onClearFilters={() => {
            setFilter(NO_FILTER)
            if (rows.every((row) => isHidden(row.kind, hidden))) {
              setHidden(NOTHING_HIDDEN)
            }
          }}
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
