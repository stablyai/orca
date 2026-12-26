// Resources › This workspace: its own CPU and memory against its host, its terminals and agents,
// and its memory over the samples the host kept.
import { View } from 'react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { spacing } from '../theme/mobile-theme'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import type { FleetHostResourceSample } from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import type { WorktreeMemory } from '../../../src/shared/diagnostics/process-stats-types'
import type { FleetHostMemoryState } from './use-mobile-fleet-host-memory'
import type { HostMetric } from './host-resource-metrics'
import { hostMetricColor, MobileHostMetricBars } from './MobileHostMetricBars'
import { MobileHostHistoryChart } from './MobileHostHistoryChart'
import { FleetUsageTable, fleetUsageUnsampledText } from './MobileFleetHostUsage'
import { cpuValue } from './MobileFleetUsageRow'

const MIB = 1024 * 1024

type Translate = ReturnType<typeof useMobileTranslation>

/** The workspace's CPU as a share of the host's cores, and its memory of the host's RAM. */
function workspaceMetrics(
  t: Translate,
  wt: WorktreeMemory,
  sample: FleetHostResourceSample | null
): HostMetric[] {
  const cores = sample?.cpuCount ?? null
  const ram = sample?.ramTotalMib ? sample.ramTotalMib * MIB : null
  return [
    {
      id: 'cpu',
      percent: cores !== null && cores > 0 ? wt.cpu / cores : null,
      detail:
        cores === null
          ? t('fleet.resources.workspaceCpu', '{{cpu}}% of one core', { cpu: cpuValue(wt.cpu) })
          : t('fleet.resources.workspaceCpuOf', '{{cpu}}% of one core · {{count}} cores', {
              cpu: cpuValue(wt.cpu),
              count: cores
            })
    },
    {
      id: 'memory',
      percent: ram === null ? null : (wt.memory / ram) * 100,
      detail:
        ram === null
          ? formatBytes(wt.memory)
          : t('fleet.resources.usedOf', '{{used}} of {{total}}', {
              used: formatBytes(wt.memory),
              total: formatBytes(ram)
            })
    }
  ]
}

export function MobileFleetWorkspaceResources(props: {
  usage: FleetHostMemoryState
  workspaceId: string
  sample: FleetHostResourceSample | null
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const note = (text: string) => (
    <ListGroup>
      <ListRow title={text} wrapTitle />
    </ListGroup>
  )
  const header = <SectionHeader title={t('fleet.resources.scope.workspace', 'This workspace')} />
  if (props.usage.kind !== 'sampled') {
    return (
      <>
        {header}
        {note(fleetUsageUnsampledText(t, props.usage))}
      </>
    )
  }
  const wt = props.usage.worktrees.find((row) => row.worktreeId === props.workspaceId)
  if (!wt) {
    return (
      <>
        {header}
        {note(
          t('fleet.resources.workspaceIdle', 'No terminals or agents run in this workspace now.')
        )}
      </>
    )
  }
  const agents = wt.chats?.length ?? 0
  const history = wt.history.map((value, index) => ({ atMs: index, value }))
  const peak = wt.history.length > 0 ? Math.max(...wt.history) : 0
  return (
    <>
      {header}
      <ListGroup>
        <ListRow
          title={wt.worktreeName}
          emphasis="content"
          subtitle={[
            wt.repoName !== wt.worktreeName ? wt.repoName : null,
            t('fleet.usage.terminalCount', '{{count}} terminals', { count: wt.sessions.length }),
            agents > 0
              ? t('fleet.resources.agentCount', '{{count}} agents', { count: agents })
              : null
          ]
            .filter((part): part is string => part !== null)
            .join(' · ')}
          detail={<MobileHostMetricBars metrics={workspaceMetrics(t, wt, props.sample)} />}
        />
      </ListGroup>
      {history.length > 1 ? (
        <ListGroup style={{ marginTop: spacing.md }}>
          <View style={{ padding: spacing.md }}>
            <MobileHostHistoryChart
              title={t('fleet.resources.workspaceMemory', 'Memory, recent samples')}
              caption={t('fleet.resources.workspacePeak', 'peak {{peak}}', {
                peak: formatBytes(peak)
              })}
              color={hostMetricColor(colors, 'memory')}
              points={history}
              startMs={0}
              endMs={history.length - 1}
              gapMs={Number.POSITIVE_INFINITY}
              max={Math.max(peak * 1.1, 1)}
              axis={[
                t('fleet.resources.chart.earlier', 'earlier'),
                t('fleet.resources.chart.now', 'now')
              ]}
            />
          </View>
        </ListGroup>
      ) : null}
      <SectionHeader title={t('fleet.resources.workspaceTerminals', 'Terminals and agents')} />
      <FleetUsageTable worktrees={[wt]} sort="memory" expandWorktreeId={wt.worktreeId} />
    </>
  )
}
