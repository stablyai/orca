import { useState } from 'react'
import { View } from 'react-native'
import { Gauge } from 'lucide-react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import type { ResourceSortOption } from '../../../src/shared/diagnostics/resource-row-order'
import { layout, spacing } from '../theme/mobile-theme'
import type { FleetHostMemoryState } from './use-mobile-fleet-host-memory'
import type { WorktreeMemory } from '../../../src/shared/diagnostics/process-stats-types'
import {
  fleetUsageTotal,
  groupFleetUsage,
  largest,
  type FleetUsageWorktree
} from './fleet-usage-groups'
import { cpuValue, MobileFleetUsageHeader, MobileFleetUsageRow } from './MobileFleetUsageRow'

type Translate = ReturnType<typeof useMobileTranslation>

function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set)
  if (!next.delete(id)) {
    next.add(id)
  }
  return next
}

/** Usage text for a host that has no reading: still reading, too old, offline or not answering. */
export function fleetUsageUnsampledText(
  t: Translate,
  state: Exclude<FleetHostMemoryState, { kind: 'sampled' }>
): string {
  switch (state.kind) {
    case 'loading':
      return t('fleet.usage.loading', 'Reading usage…')
    case 'old':
      return t('fleet.usage.old', 'Update Orca on this host to see its usage by workspace.')
    case 'offline':
      return t('fleet.usage.offline', 'Unreachable: this host is offline, so its usage is unknown.')
    case 'error':
      return t('fleet.usage.error', 'The host did not answer: {{reason}}', {
        reason: state.message
      })
  }
}

/** Memory, CPU or Name, for every usage table on the page. */
export function FleetUsageSortControl(props: {
  sort: ResourceSortOption
  onSort: (sort: ResourceSortOption) => void
}) {
  const t = useMobileTranslation()
  return (
    <>
      <SectionHeader first title={t('fleet.usage.sortBy', 'Sort by')} />
      <View style={{ paddingHorizontal: layout.groupInset, paddingBottom: spacing.sm }}>
        <MobileSegmentedControl<ResourceSortOption>
          fill
          selected={props.sort}
          onSelect={props.onSort}
          testIDPrefix="fleet-usage-sort-"
          segments={[
            { value: 'memory', label: t('fleet.usage.sort.memory', 'Memory') },
            { value: 'cpu', label: t('fleet.usage.sort.cpu', 'CPU') },
            { value: 'name', label: t('fleet.usage.sort.name', 'Name') }
          ]}
        />
      </View>
    </>
  )
}

/** A host's usage as the desktop's resource popover lists it: projects, their workspaces, and a
 *  workspace's terminals indented under it, in a sort the person picks. */
export function MobileFleetHostUsage({
  state,
  highlightWorktreeId = null
}: {
  state: FleetHostMemoryState
  highlightWorktreeId?: string | null
}) {
  const t = useMobileTranslation()
  const [sort, setSort] = useState<ResourceSortOption>('memory')
  if (state.kind !== 'sampled') {
    return (
      <MobileStateView
        icon={Gauge}
        loading={state.kind === 'loading'}
        title={fleetUsageUnsampledText(t, state)}
      />
    )
  }
  const { worktrees } = state
  const total = fleetUsageTotal(worktrees)
  return (
    <View>
      <FleetUsageSortControl sort={sort} onSort={setSort} />
      <SectionHeader
        title={t('fleet.usage.summary', '{{memory}} · CPU {{cpu}}% in {{count}} workspaces', {
          memory: formatBytes(total.memory),
          cpu: cpuValue(total.cpu),
          count: worktrees.length
        })}
      />
      <FleetUsageTable
        worktrees={worktrees}
        sort={sort}
        highlightWorktreeId={highlightWorktreeId}
      />
    </View>
  )
}

/** One host's projects, workspaces and terminals as table rows. */
export function FleetUsageTable({
  worktrees,
  sort,
  highlightWorktreeId = null,
  expandWorktreeId = null
}: {
  worktrees: readonly WorktreeMemory[]
  sort: ResourceSortOption
  highlightWorktreeId?: string | null
  /** A workspace whose terminals start shown. */
  expandWorktreeId?: string | null
}) {
  const t = useMobileTranslation()
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(expandWorktreeId === null ? [] : [expandWorktreeId])
  )
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const groups = groupFleetUsage(worktrees, sort)
  const showProjects = groups.length > 1
  const max = {
    group: { cpu: largest(groups.map((g) => g.cpu)), memory: largest(groups.map((g) => g.memory)) },
    worktree: {
      cpu: largest(worktrees.map((wt) => wt.cpu)),
      memory: largest(worktrees.map((wt) => wt.memory))
    }
  }
  const worktreeRows = (wt: FleetUsageWorktree, level: number) => {
    const expanded = open.has(wt.worktreeId)
    const hasTerminals = wt.sessions.length > 0 || (wt.chats?.length ?? 0) > 0
    return [
      <MobileFleetUsageRow
        key={wt.worktreeId}
        level={level}
        title={wt.worktreeName}
        subtitle={[
          !showProjects && wt.repoName !== wt.worktreeName ? wt.repoName : null,
          t('fleet.usage.terminalCount', '{{count}} terminals', { count: wt.sessions.length }),
          wt.chats && wt.chats.length > 0
            ? t('fleet.resources.agentCount', '{{count}} agents', { count: wt.chats.length })
            : null
        ]
          .filter((part): part is string => part !== null)
          .join(' · ')}
        cpu={wt.cpu}
        memory={wt.memory}
        maxCpu={max.worktree.cpu}
        maxMemory={max.worktree.memory}
        highlighted={wt.worktreeId === highlightWorktreeId}
        expanded={hasTerminals ? expanded : undefined}
        onPress={hasTerminals ? () => setOpen((prev) => toggled(prev, wt.worktreeId)) : undefined}
      />,
      ...(expanded ? terminalRows(t, wt, level + 1, max.worktree) : [])
    ]
  }
  return (
    <ListGroup>
      {worktrees.length === 0 ? (
        <ListRow
          title={t('fleet.usage.empty', 'No terminals or agents run on this host.')}
          wrapTitle
        />
      ) : (
        <MobileFleetUsageHeader />
      )}
      {groups.flatMap((group) => {
        if (!showProjects) {
          return group.worktrees.flatMap((wt) => worktreeRows(wt, 0))
        }
        const isCollapsed = collapsed.has(group.repoId)
        return [
          <MobileFleetUsageRow
            key={`project:${group.repoId}`}
            level={0}
            title={group.repoName}
            subtitle={t('fleet.usage.workspaceCount', '{{count}} workspaces', {
              count: group.worktrees.length
            })}
            cpu={group.cpu}
            memory={group.memory}
            maxCpu={max.group.cpu}
            maxMemory={max.group.memory}
            expanded={!isCollapsed}
            onPress={() => setCollapsed((prev) => toggled(prev, group.repoId))}
          />,
          ...(isCollapsed ? [] : group.worktrees.flatMap((wt) => worktreeRows(wt, 1)))
        ]
      })}
    </ListGroup>
  )
}

function terminalRows(
  t: Translate,
  wt: FleetUsageWorktree,
  level: number,
  max: { cpu: number; memory: number }
) {
  const chats = (wt.chats ?? []).map((chat) => (
    <MobileFleetUsageRow
      key={`${wt.worktreeId}:chat:${chat.agentSessionId}`}
      level={level}
      title={chat.name ?? chat.agent}
      subtitle={chat.name === null ? undefined : chat.agent}
      cpu={chat.cpu}
      memory={chat.memory}
      maxCpu={max.cpu}
      maxMemory={max.memory}
    />
  ))
  const terminals = wt.sessions.map((session) => (
    <MobileFleetUsageRow
      key={`${wt.worktreeId}:${session.sessionId}`}
      level={level}
      title={t('fleet.usage.terminal', 'Terminal {{n}}', { n: session.number })}
      subtitle={
        session.pid > 0 ? t('fleet.usage.pid', 'pid {{pid}}', { pid: session.pid }) : undefined
      }
      mono
      cpu={session.cpu}
      memory={session.memory}
      maxCpu={max.cpu}
      maxMemory={max.memory}
    />
  ))
  return [...terminals, ...chats]
}
