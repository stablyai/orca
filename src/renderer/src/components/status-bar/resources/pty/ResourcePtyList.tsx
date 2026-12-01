import { useMemo } from 'react'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import type { ResourcePtyGroup, ResourcePtyRow as PtyRow } from './resource-pty-view-model'
import { ResourcePtyRow } from './ResourcePtyRow'
import { cn } from '@/lib/class-names'
import { RESOURCE_ROW_CLS, ResourceRowLead } from '../popover/resource-usage-metrics'
import { resourceProjectGroupLabel } from '../popover/resource-project-group-label'

type ListItem =
  | { kind: 'project'; key: string; name: string | null; count: number }
  | { kind: 'workspace'; key: string; name: string; count: number }
  | { kind: 'session'; key: string; row: PtyRow; level: number }

export function ResourcePtyList({
  groups,
  scrollElement,
  observedAt,
  unverifiable,
  ending,
  errors,
  selected,
  onSelect,
  onEnd,
  onNavigate
}: {
  groups: readonly ResourcePtyGroup[]
  scrollElement: HTMLDivElement | null
  observedAt: number | null
  unverifiable: boolean
  ending: ReadonlySet<string>
  errors: ReadonlyMap<string, string>
  selected: ReadonlySet<string>
  onSelect: (row: PtyRow) => void
  onEnd: (row: PtyRow) => void
  onNavigate: (tabId: string, paneKey: string | null) => void
}) {
  const t = useTranslate()
  const items = useMemo(() => {
    const result: ListItem[] = []
    for (const group of groups) {
      result.push({
        kind: 'project',
        key: JSON.stringify(['project', group.id]),
        name: group.name,
        count: group.workspaces.reduce((count, workspace) => count + workspace.rows.length, 0)
      })
      for (const workspace of group.workspaces) {
        if (workspace.name) {
          result.push({
            kind: 'workspace',
            key: JSON.stringify(['workspace', group.id, workspace.id]),
            name: workspace.name,
            count: workspace.rows.length
          })
        }
        for (const row of workspace.rows) {
          // Same rule as Resources: a terminal's checkbox sits under its parent's name.
          result.push({ kind: 'session', key: row.identity, row, level: workspace.name ? 2 : 1 })
        }
      }
    }
    return result
  }, [groups])
  return (
    <VirtualizedList
      rows={items}
      getRowKey={(item) => item.key}
      scrollElement={scrollElement}
      estimateRowHeightPx={28}
      announceListPosition
      renderRow={(item) => {
        switch (item.kind) {
          case 'project':
            return (
              <h3
                key={item.key}
                className={cn(RESOURCE_ROW_CLS, 'font-medium hover:bg-transparent')}
                title={item.name ?? undefined}
              >
                <ResourceRowLead level={0}>
                  <span className="min-w-0 flex-1 truncate">
                    {item.name === null
                      ? t('resourceManager.pty.unassigned', 'Unassigned')
                      : resourceProjectGroupLabel(item.name, t)}
                  </span>
                </ResourceRowLead>
                <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                  {item.count}
                </span>
              </h3>
            )
          case 'workspace':
            return (
              <div
                key={item.key}
                className={cn(RESOURCE_ROW_CLS, 'hover:bg-transparent')}
                title={item.name}
              >
                <ResourceRowLead level={1}>
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                </ResourceRowLead>
                <span className="shrink-0 text-muted-foreground tabular-nums">{item.count}</span>
              </div>
            )
          case 'session':
            return (
              <ResourcePtyRow
                key={item.key}
                row={item.row}
                level={item.level}
                observedAt={observedAt}
                unverifiable={unverifiable}
                ending={!!item.row.session.exiting || ending.has(item.row.identity)}
                error={errors.get(item.row.identity)}
                selected={selected.has(item.row.identity)}
                onSelect={onSelect}
                onEnd={onEnd}
                onNavigate={onNavigate}
              />
            )
        }
      }}
    />
  )
}
