import { Check, Trash2 } from 'lucide-react'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { formatBytes } from '#shared/text/format-bytes'
import { useTranslate } from '@/i18n/use-translate'
import { getWorkspaceSpaceFilteredSummary } from './manager/workspace-space-filtered-summary'
import type { WorkspaceSpaceSortKey } from './manager/workspace-space-presentation'
import type { useWorkspaceSpaceManagerPanel } from './manager/use-workspace-space-manager-panel'

type WorkspaceSpaceManagerModel = ReturnType<typeof useWorkspaceSpaceManagerPanel>

export function WorkspaceSpaceManagerToolbar({
  model
}: {
  model: WorkspaceSpaceManagerModel
}): React.JSX.Element {
  const t = useTranslate()
  const filterLabel = t(
    'auto.components.status.bar.WorkspaceSpaceManagerPanel.6f8f6a6b04',
    'Filter workspaces'
  )
  const {
    allVisibleSelected,
    deleteSelected,
    hasRows,
    onlyDeletable,
    query,
    rows,
    selectedDeletableIds,
    selectedReclaimableBytes,
    selectSortKey,
    setOnlyDeletable,
    setQuery,
    setSelectedIds,
    sortKey,
    toggleVisibleSelection,
    visibleDeletableIds
  } = model
  const filteredSummary = getWorkspaceSpaceFilteredSummary(rows, query, onlyDeletable)
  return (
    <>
      {selectedDeletableIds.length > 0 ? (
        <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background/95 px-2 py-1 shadow-xs">
          <div className="min-w-0 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {t(
                'auto.components.status.bar.WorkspaceSpaceManagerPanel.selectedCount',
                '{{count}} selected',
                { count: selectedDeletableIds.length, defaultValue_one: '{{count}} selected' }
              )}
            </span>
            <span className="mx-1.5">·</span>
            <span>
              {t(
                'auto.components.status.bar.WorkspaceSpaceManagerPanel.reclaimableSize',
                '{{size}} reclaimable',
                {
                  size: formatBytes(selectedReclaimableBytes)
                }
              )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectedIds(new Set<string>())}
              disabled={selectedDeletableIds.length === 0}
              className="!px-3"
            >
              {t('auto.components.status.bar.WorkspaceSpaceManagerPanel.e4a12c455b', 'Clear')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={deleteSelected}
              disabled={selectedDeletableIds.length === 0}
              className="min-w-[9.5rem] gap-1.5 !px-3.5"
            >
              <Trash2 className="size-3.5" />
              {t(
                'auto.components.status.bar.WorkspaceSpaceManagerPanel.5caccea440',
                'Delete selected'
              )}
            </Button>
          </div>
        </div>
      ) : null}

      {hasRows ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-40 flex-1">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={filterLabel}
              placeholder={filterLabel}
              className="h-8"
            />
          </div>

          <Select
            value={sortKey}
            onValueChange={(value) => selectSortKey(value as WorkspaceSpaceSortKey)}
          >
            <SelectTrigger
              size="sm"
              className="w-28"
              aria-label={t('components.workspace.cleanup.browse.sortBy', 'Sort by')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="size">
                {t('auto.components.status.bar.WorkspaceSpaceManagerPanel.33aef3e9cc', 'Size')}
              </SelectItem>
              <SelectItem value="name">
                {t('auto.components.status.bar.WorkspaceSpaceManagerPanel.243287ac60', 'Name')}
              </SelectItem>
              <SelectItem value="repo">
                {t(
                  'auto.components.status.bar.WorkspaceSpaceManagerPanel.81f14d9924',
                  'Repository'
                )}
              </SelectItem>
              <SelectItem value="activity">
                {t('auto.components.status.bar.WorkspaceSpaceManagerPanel.d7ac56452e', 'Activity')}
              </SelectItem>
            </SelectContent>
          </Select>

          <Button
            variant={onlyDeletable ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setOnlyDeletable((current) => !current)}
            aria-pressed={onlyDeletable}
            className="min-w-24"
            aria-label={t(
              'auto.components.status.bar.WorkspaceSpaceManagerPanel.81aaf1de65',
              'Show only deletable workspaces'
            )}
          >
            {onlyDeletable
              ? t('auto.components.status.bar.WorkspaceSpaceManagerPanel.b2f82ed5ae', 'Deletable')
              : t('auto.components.status.bar.WorkspaceSpaceManagerPanel.ef890d31b9', 'All')}
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={toggleVisibleSelection}
            disabled={visibleDeletableIds.length === 0}
            className="min-w-24"
            aria-label={
              allVisibleSelected
                ? t(
                    'auto.components.status.bar.WorkspaceSpaceManagerPanel.697d60c456',
                    'Clear visible selection'
                  )
                : t(
                    'auto.components.status.bar.WorkspaceSpaceManagerPanel.1d0f8300d1',
                    'Select visible deletable workspaces'
                  )
            }
          >
            <Check className="size-3.5" />
            {allVisibleSelected
              ? t('auto.components.status.bar.WorkspaceSpaceManagerPanel.e4a12c455b', 'Clear')
              : t('auto.components.status.bar.WorkspaceSpaceManagerPanel.f39d291997', 'Select')}
          </Button>
        </div>
      ) : null}

      {hasRows && filteredSummary.isFiltered ? (
        <div
          data-testid="workspace-space-filtered-summary"
          className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground"
        >
          <span>
            {t('workspaceSpace.filtered.matchingCount', 'Matching workspaces: {{count}}', {
              count: filteredSummary.matchingCount
            })}
          </span>
          {filteredSummary.matchingCount > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {filteredSummary.measuredCount === 0
                  ? t(
                      'workspaceSpace.filtered.measuredUnavailable',
                      'Measured size: — (0 of {{total}} scanned)',
                      { total: filteredSummary.matchingCount }
                    )
                  : filteredSummary.measuredCount < filteredSummary.matchingCount
                    ? t(
                        'workspaceSpace.filtered.measuredPartial',
                        'Measured size: {{size}} ({{measured}} of {{total}} scanned)',
                        {
                          size: formatBytes(filteredSummary.measuredBytes),
                          measured: filteredSummary.measuredCount,
                          total: filteredSummary.matchingCount
                        }
                      )
                    : t('workspaceSpace.filtered.measuredSize', 'Measured size: {{size}}', {
                        size: formatBytes(filteredSummary.measuredBytes)
                      })}
              </span>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
