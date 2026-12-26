import { useState } from 'react'
import { View } from 'react-native'
import { Gauge } from 'lucide-react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import {
  sortResourceRows,
  type ResourceSortOption
} from '../../../src/shared/diagnostics/resource-row-order'
import { fleetUsageTotal } from './fleet-usage-groups'
import { FleetUsageSortControl, FleetUsageTable } from './MobileFleetHostUsage'
import { cpuValue } from './MobileFleetUsageRow'
import { MobileHostMetricBars } from './MobileHostMetricBars'
import { MobileFleetHostResources } from './MobileFleetHostResources'
import { hostResourceMetrics } from './host-resource-metrics'
import type { WorkspaceUsageRow } from './use-workspace-usage'
import type { WorkspaceUsageScope } from './workspace-usage-scope'

/** Resources for one paired computer, or every host the phone reaches: each host's CPU, memory,
 *  disk and worker slots, then its workspaces. An unreachable host says so; it never reads as zero. */
export function MobileWorkspaceUsage({
  scope,
  rows,
  onOpenHost,
  highlightWorktreeId = null
}: {
  scope: WorkspaceUsageScope
  rows: readonly WorkspaceUsageRow[]
  /** Opens a host's details; absent where the list cannot open one. */
  onOpenHost?: (row: WorkspaceUsageRow) => void
  highlightWorktreeId?: string | null
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [sort, setSort] = useState<ResourceSortOption>('memory')
  if (scope.kind === 'host') {
    const row = rows[0]
    return (
      <MobileFleetHostResources
        host={{
          name: row?.name ?? '',
          sample: row?.sample ?? null,
          history: row?.history ?? null,
          usage: row?.state ?? { kind: 'loading' }
        }}
        highlightWorktreeId={highlightWorktreeId}
        workspaceId={highlightWorktreeId}
      />
    )
  }
  if (rows.length === 0) {
    return (
      <MobileStateView
        icon={Gauge}
        title={t('fleet.usage.noComputers', 'Pair a computer to see its usage by workspace.')}
      />
    )
  }
  const totals = new Map(
    rows.flatMap((row) =>
      row.state.kind === 'sampled' ? [[row.key, fleetUsageTotal(row.state.worktrees)] as const] : []
    )
  )
  const ordered = sortResourceRows([...rows], sort, (row) => ({
    cpu: totals.get(row.key)?.cpu ?? -1,
    memory: totals.get(row.key)?.memory ?? -1,
    name: row.name,
    id: row.key
  }))
  const via = (row: WorkspaceUsageRow) =>
    row.via === null ? null : t('fleet.usage.via', 'via {{computer}}', { computer: row.via })
  const stateText = (row: WorkspaceUsageRow): string | null => {
    switch (row.state.kind) {
      case 'sampled': {
        const total = totals.get(row.key)
        return total
          ? t('fleet.usage.summary', '{{memory}} · CPU {{cpu}}% in {{count}} workspaces', {
              memory: formatBytes(total.memory),
              cpu: cpuValue(total.cpu),
              count: row.state.worktrees.length
            })
          : null
      }
      case 'loading':
        return t('fleet.usage.state.reading', 'Reading…')
      case 'old':
        return t('fleet.usage.state.old', 'Update Orca')
      case 'offline':
        return t('fleet.usage.state.unreachable', 'Unreachable')
      case 'error':
        return row.state.message
    }
  }
  return (
    <View>
      <FleetUsageSortControl sort={sort} onSort={setSort} />
      <SectionHeader title={t('fleet.usage.hosts', 'Hosts')} />
      <ListGroup>
        {ordered.map((row) => {
          const unreachable = row.state.kind === 'offline' || row.state.kind === 'error'
          return (
            <ListRow
              key={row.key}
              title={row.name}
              emphasis="content"
              subtitle={[via(row), stateText(row)].filter(Boolean).join(' · ') || undefined}
              subtitleColor={unreachable ? colors.statusAmberText : undefined}
              detail={
                row.sample && !unreachable ? (
                  <MobileHostMetricBars metrics={hostResourceMetrics(t, row.sample)} />
                ) : undefined
              }
              navigates={onOpenHost !== undefined}
              onPress={onOpenHost ? () => onOpenHost(row) : undefined}
            />
          )
        })}
      </ListGroup>
      {ordered.map((row) =>
        row.state.kind === 'sampled' ? (
          <View key={row.key}>
            <SectionHeader title={[row.name, via(row)].filter(Boolean).join(' · ')} />
            <FleetUsageTable
              worktrees={row.state.worktrees}
              sort={sort}
              highlightWorktreeId={highlightWorktreeId}
            />
          </View>
        ) : null
      )}
    </View>
  )
}
