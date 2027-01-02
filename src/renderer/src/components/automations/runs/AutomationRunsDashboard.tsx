import React, { useDeferredValue, useMemo, useRef } from 'react'
import { AlertCircle, Search } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { RailPageBody, RailPageNotice, RAIL_PAGE_GUTTER_X } from '@/components/rail-page/RailPage'
import { RailPageSearch } from '@/components/rail-page/RailPageSearch'
import { RailPageFilterButton, RailPageToolbar } from '@/components/rail-page/RailPageToolbar'
import { cn } from '@/lib/class-names'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import type { Worktree } from '#shared/worktree/types'
import {
  buildAutomationRunsHostOptions,
  countAutomationRunOutcomes,
  filterAutomationRunsDashboardEntries,
  getAutomationRunsHostKey,
  getAutomationRunsScope,
  type AutomationRunsDashboardEntry,
  type AutomationRunsDashboardFailure,
  type AutomationRunsFilter,
  type AutomationRunsStatusFilter
} from './automation-runs-dashboard-model'
import { AutomationRunsTable } from './AutomationRunsTable'
import { AUTOMATIONS_FLUSH_BAND_CLASS } from '../use-automations-list-chrome'

const STATUS_LABELS: Record<AutomationRunsStatusFilter, { key: string; fallback: string }> = {
  all: { key: 'allStatuses', fallback: 'All statuses' },
  successful: { key: 'successful', fallback: 'Successful' },
  failed: { key: 'failed', fallback: 'Failed' },
  active: { key: 'active', fallback: 'In progress' },
  skipped: { key: 'skipped', fallback: 'Skipped' }
}

function isStatusFilter(value: string): value is AutomationRunsStatusFilter {
  return Object.hasOwn(STATUS_LABELS, value)
}

function SummaryCard({ label, value }: { label: string; value: number | null }): React.JSX.Element {
  return (
    <div className="rounded-lg border border-border/60 bg-card px-3 py-2.5 text-card-foreground">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-medium tabular-nums">{value ?? '—'}</div>
    </div>
  )
}

export function AutomationRunsDashboard({
  tabs,
  notice,
  filter,
  onFilterChange,
  rows,
  entries,
  failures,
  loading,
  hasMore,
  onLoadMore,
  now,
  onOpenRun,
  worktreeForRun
}: {
  tabs: React.ReactNode
  notice: React.ReactNode
  filter: AutomationRunsFilter
  onFilterChange: React.Dispatch<React.SetStateAction<AutomationRunsFilter>>
  rows: readonly AutomationListRow[]
  entries: readonly AutomationRunsDashboardEntry[]
  failures: readonly AutomationRunsDashboardFailure[]
  loading: boolean
  hasMore: boolean
  onLoadMore: () => void
  now: number
  onOpenRun: (entry: AutomationRunsDashboardEntry) => void
  worktreeForRun: (entry: AutomationRunsDashboardEntry) => Pick<Worktree, 'displayName'> | null
}): React.JSX.Element {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const inputRef = useRef<HTMLInputElement>(null)
  const tableScrollLeftRef = useRef(0)
  const { query, status, hostKeys, selectedHostLabels } = filter
  const deferredQuery = useDeferredValue(query)
  const hostOptions = useMemo(
    () =>
      buildAutomationRunsHostOptions(rows, hostKeys, selectedHostLabels ?? {}, (row) => {
        const scope = getAutomationRunsScope(row)
        return t(
          `auto.components.automations.AutomationRunsDashboard.${scope}`,
          scope === 'local' ? 'Local' : 'Remote'
        )
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
    [rows, hostKeys, selectedHostLabels, languageRevision, t]
  )
  const hostEntries = useMemo(
    () => filterAutomationRunsDashboardEntries({ entries, status: 'all', query: '', hostKeys }),
    [entries, hostKeys]
  )
  const visibleEntries = useMemo(
    () => filterAutomationRunsDashboardEntries({ entries, status, query: deferredQuery, hostKeys }),
    [deferredQuery, entries, hostKeys, status]
  )
  const counts = useMemo(() => countAutomationRunOutcomes(hostEntries, now), [hostEntries, now])
  const visibleFailures = failures.filter(
    (failure) => hostKeys.length === 0 || hostKeys.includes(getAutomationRunsHostKey(failure.row))
  )
  const scopedRows = rows.filter(
    (row) => hostKeys.length === 0 || hostKeys.includes(getAutomationRunsHostKey(row))
  )
  const failedRowKeys = new Set(visibleFailures.map((failure) => failure.row.key))
  // Why: with every history read failed, zeros and "No runs yet" would assert facts nobody checked.
  const historyUnavailable =
    !loading &&
    scopedRows.length > 0 &&
    hostEntries.length === 0 &&
    scopedRows.every((row) => failedRowKeys.has(row.key))
  // A refresh starts from nothing, so its zeros are unchecked too.
  const countsUnknown = historyUnavailable || (loading && entries.length === 0)
  const activeFilterCount = (status === 'all' ? 0 : 1) + (hostKeys.length > 0 ? 1 : 0)

  const toggleHost = (host: { key: string; label: string }): void => {
    onFilterChange((current) => {
      const { [host.key]: _removed, ...otherLabels } = current.selectedHostLabels ?? {}
      return current.hostKeys.includes(host.key)
        ? {
            ...current,
            hostKeys: current.hostKeys.filter((candidate) => candidate !== host.key),
            selectedHostLabels: otherLabels
          }
        : {
            ...current,
            hostKeys: [...current.hostKeys, host.key],
            selectedHostLabels: { ...otherLabels, [host.key]: host.label }
          }
    })
  }

  return (
    <>
      <RailPageToolbar
        start={tabs}
        className={AUTOMATIONS_FLUSH_BAND_CLASS}
        end={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <RailPageFilterButton activeCount={activeFilterCount} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    {t('auto.components.automations.AutomationRunsDashboard.host', 'Host')}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="scrollbar-sleek max-h-80 overflow-y-auto">
                    <DropdownMenuCheckboxItem
                      checked={hostKeys.length === 0}
                      onCheckedChange={() =>
                        onFilterChange((current) => ({
                          ...current,
                          hostKeys: [],
                          selectedHostLabels: {}
                        }))
                      }
                    >
                      {t('auto.components.automations.hostPicker.allHosts', 'All hosts')}
                    </DropdownMenuCheckboxItem>
                    {hostOptions.map((host) => (
                      <DropdownMenuCheckboxItem
                        key={host.key}
                        checked={hostKeys.includes(host.key)}
                        onCheckedChange={() => toggleHost(host)}
                        onSelect={(event) => event.preventDefault()}
                      >
                        {host.label}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    {t('auto.components.automations.AutomationRunsDashboard.status', 'Status')}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup
                      value={status}
                      onValueChange={(value) => {
                        if (isStatusFilter(value)) {
                          onFilterChange((current) => ({ ...current, status: value }))
                        }
                      }}
                    >
                      {Object.entries(STATUS_LABELS).map(([value, label]) => (
                        <DropdownMenuRadioItem key={value} value={value}>
                          {t(
                            `auto.components.automations.AutomationRunsDashboard.status.${label.key}`,
                            label.fallback
                          )}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </DropdownMenuContent>
            </DropdownMenu>
            <RailPageSearch inputRef={inputRef} hasValue={query !== ''} focusTarget="automations">
              <div className="relative w-full">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={inputRef}
                  value={query}
                  onChange={(event) => {
                    const query = event.target.value
                    onFilterChange((current) => ({ ...current, query }))
                  }}
                  placeholder={t(
                    'auto.components.automations.AutomationRunsDashboard.search',
                    'Search runs…'
                  )}
                  aria-label={t(
                    'auto.components.automations.AutomationRunsDashboard.searchLabel',
                    'Search runs'
                  )}
                  data-escape-clears-value={query !== '' ? 'true' : undefined}
                  data-automations-page-search=""
                  data-rail-page-focus-target=""
                  density="compact"
                  surface="background"
                  inset="leadingIcon"
                  adornment={query === '' ? 'shortcut' : 'none'}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape' || query === '' || isImeOwnedKeyboardEvent(event)) {
                      return
                    }
                    event.preventDefault()
                    onFilterChange((current) => ({ ...current, query: '' }))
                  }}
                />
              </div>
            </RailPageSearch>
          </>
        }
      />
      <RailPageNotice>{notice}</RailPageNotice>
      <RailPageBody>
        <div
          className={cn('my-3 grid shrink-0 grid-cols-2 gap-2 md:grid-cols-4', RAIL_PAGE_GUTTER_X)}
        >
          <SummaryCard
            label={t(
              'auto.components.automations.AutomationRunsDashboard.successful24h',
              'Successful · 24h'
            )}
            value={countsUnknown ? null : counts.successful24h}
          />
          <SummaryCard
            label={t(
              'auto.components.automations.AutomationRunsDashboard.failed24h',
              'Failed · 24h'
            )}
            value={countsUnknown ? null : counts.failed24h}
          />
          <SummaryCard
            label={t(
              'auto.components.automations.AutomationRunsDashboard.successful7d',
              'Successful · 7d'
            )}
            value={countsUnknown ? null : counts.successful7d}
          />
          <SummaryCard
            label={t('auto.components.automations.AutomationRunsDashboard.failed7d', 'Failed · 7d')}
            value={countsUnknown ? null : counts.failed7d}
          />
        </div>

        {visibleFailures.length > 0 ? (
          <RailPageNotice>
            <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span>
                {t(
                  'auto.components.automations.AutomationRunsDashboard.historyUnavailable',
                  'Run history is unavailable for {{count}} automations. Counts include available history only.',
                  {
                    count: visibleFailures.length,
                    defaultValue_one:
                      'Run history is unavailable for {{count}} automation. Counts include available history only.'
                  }
                )}
              </span>
            </div>
          </RailPageNotice>
        ) : null}

        <AutomationRunsTable
          // Why: a changed filter is a new result set, so its table starts at the newest run.
          key={JSON.stringify([deferredQuery.trim(), status, hostKeys])}
          entries={visibleEntries}
          scrollLeftRef={tableScrollLeftRef}
          hasLoadedRuns={entries.length > 0}
          historyUnavailable={historyUnavailable}
          loading={loading}
          hasMore={hasMore}
          onLoadMore={onLoadMore}
          onOpenRun={onOpenRun}
          worktreeForRun={worktreeForRun}
        />
      </RailPageBody>
    </>
  )
}
