// One host's resources: its bars now, its last hour as charts, then its usage by workspace.
import { View } from 'react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import type { FleetHostResourceSample } from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { layout, spacing } from '../theme/mobile-theme'
import { hostResourceMetrics } from './host-resource-metrics'
import { hostMetricColor, MobileHostMetricBars, useHostMetricLabels } from './MobileHostMetricBars'
import { MobileHostHistoryChart, type HostHistoryPoint } from './MobileHostHistoryChart'
import {
  useMobileFleetHostResourceHistory,
  type HostResourceHistoryState
} from './use-mobile-fleet-host-resource-history'
import { MobileFleetHostUsage } from './MobileFleetHostUsage'
import type { FleetHostMemoryState } from './use-mobile-fleet-host-memory'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import type { FleetResourcesScope } from '../storage/preferences'
import { useFleetResourcesScope } from './use-fleet-resources-scope'
import { MobileFleetWorkspaceResources } from './MobileFleetWorkspaceResources'

const HOUR_MS = 60 * 60 * 1000
const MIB = 1024 * 1024

export type FleetResourceHost = {
  name: string
  sample: FleetHostResourceSample | null
  history: { computerId: string; host: string } | null
  usage: FleetHostMemoryState
}

export function MobileFleetHostResources(props: {
  host: FleetResourceHost
  /** A workspace to mark in the usage table, e.g. the one its sheet opened this from. */
  highlightWorktreeId?: string | null
  /** False when the coordinator is too old to keep a host's last hour. */
  historyRead?: boolean
  /** False while a hidden tab keeps it mounted. */
  active?: boolean
  /** Opened from this workspace: This workspace | All at the top. Absent: All, without the switch. */
  workspaceId?: string | null
}) {
  const historyRead = props.historyRead ?? true
  const t = useMobileTranslation()
  const { client } = useHostClient(props.host.history?.computerId ?? '')
  const history = useMobileFleetHostResourceHistory(
    props.host.history && historyRead && props.active !== false ? client : null,
    props.host.history?.host ?? null
  )
  const choice = useFleetResourcesScope()
  const workspaceId = props.workspaceId ?? null
  const scope: FleetResourcesScope | null = workspaceId === null ? 'all' : choice.scope
  const historyState = !historyRead ? 'old' : props.host.history ? history : null
  return (
    <View>
      {workspaceId !== null ? (
        <View style={{ paddingHorizontal: layout.groupInset, paddingTop: spacing.sm }}>
          <MobileSegmentedControl<FleetResourcesScope>
            fill
            tabs
            selected={scope ?? 'workspace'}
            onSelect={choice.pick}
            testIDPrefix="fleet-resources-scope-"
            segments={[
              { value: 'workspace', label: t('fleet.resources.scope.workspace', 'This workspace') },
              { value: 'all', label: t('fleet.resources.scope.all', 'All') }
            ]}
          />
        </View>
      ) : null}
      {props.host.sample ? (
        <>
          <SectionHeader first={workspaceId === null} title={t('fleet.resources.now', 'Now')} />
          <ListGroup>
            <ListRow
              title={props.host.name}
              emphasis="content"
              detail={<MobileHostMetricBars metrics={hostResourceMetrics(t, props.host.sample)} />}
            />
          </ListGroup>
        </>
      ) : null}
      {scope === 'workspace' && workspaceId !== null ? (
        <MobileFleetWorkspaceResources
          usage={props.host.usage}
          workspaceId={workspaceId}
          sample={props.host.sample}
        />
      ) : null}
      <SectionHeader
        first={!props.host.sample && workspaceId === null}
        title={t('fleet.resources.lastHour', 'Last hour')}
      />
      <HostHistoryCharts state={historyState} />
      {scope === 'all' ? (
        <MobileFleetHostUsage
          state={props.host.usage}
          highlightWorktreeId={props.highlightWorktreeId ?? null}
        />
      ) : null}
    </View>
  )
}

function peak(values: readonly (number | null)[]): number | null {
  const known = values.filter((v): v is number => v !== null)
  return known.length === 0 ? null : Math.max(...known)
}

function HostHistoryCharts({ state }: { state: HostResourceHistoryState | 'old' | null }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const labels = useHostMetricLabels()
  const note = (text: string) => (
    <ListGroup>
      <ListRow title={text} wrapTitle />
    </ListGroup>
  )
  if (state === null) {
    return note(
      t(
        'fleet.resources.noHistory',
        'History is kept by a coordinator with Fleet on. Turn on Fleet in Settings → Experimental on this computer.'
      )
    )
  }
  if (state === 'old') {
    return note(
      t('fleet.resources.historyOld', 'Update Orca on the coordinator to see a host’s last hour.')
    )
  }
  if (state.kind === 'unreadable') {
    return note(
      t(
        'fleet.page.unreadable',
        'The coordinator answered in a form this Orca cannot read. Update Orca on both sides.'
      )
    )
  }
  if (state.kind === 'loading') {
    return note(t('fleet.resources.readingHistory', 'Reading the last hour…'))
  }
  if (state.kind === 'error') {
    return note(
      t('fleet.resources.historyError', 'The coordinator did not answer: {{reason}}', {
        reason: state.message
      })
    )
  }
  const samples = state.history.samples
  if (samples.length === 0) {
    return note(
      t(
        'fleet.resources.historyEmpty',
        'No samples yet. The coordinator reads its hosts every 30 s.'
      )
    )
  }
  const endMs = Date.parse(samples[samples.length - 1].at)
  const startMs = endMs - HOUR_MS
  const gapMs = state.history.everyMs * 3
  const series = (value: (s: FleetHostResourceSample) => number | null): HostHistoryPoint[] =>
    samples.map((s) => ({ atMs: Date.parse(s.at), value: value(s) }))
  const last = samples[samples.length - 1]
  const load = series((s) => s.load1)
  const loadPeak = peak(load.map((p) => p.value))
  const cores = last.cpuCount
  const memory = series((s) =>
    s.ramTotalMib === null || s.ramAvailableMib === null ? null : s.ramTotalMib - s.ramAvailableMib
  )
  const memoryPeak = peak(memory.map((p) => p.value))
  const slots = series((s) => s.workers)
  const slotsPeak = peak(slots.map((p) => p.value)) ?? 0
  const charts = [
    <MobileHostHistoryChart
      key="cpu"
      title={t('fleet.resources.chart.cpu', 'CPU and load')}
      caption={
        last.load1 === null || cores === null
          ? cores === null
            ? ''
            : t('fleet.resources.cores', '{{count}} cores', { count: cores })
          : t(
              'fleet.resources.chart.loadCaption',
              'load {{load}} · peak {{peak}} · {{count}} cores',
              {
                load: last.load1.toFixed(1),
                peak: (loadPeak ?? 0).toFixed(1),
                count: cores
              }
            )
      }
      color={hostMetricColor(colors, 'cpu')}
      points={load}
      startMs={startMs}
      endMs={endMs}
      gapMs={gapMs}
      max={Math.max(cores ?? 0, loadPeak ?? 0, 1) * 1.1}
      limit={cores ?? undefined}
    />,
    ...(last.ramTotalMib !== null && last.ramTotalMib > 0
      ? [
          <MobileHostHistoryChart
            key="memory"
            title={labels.memory}
            caption={t('fleet.resources.chart.peakOf', 'peak {{peak}} of {{total}}', {
              peak: formatBytes((memoryPeak ?? 0) * MIB),
              total: formatBytes(last.ramTotalMib * MIB)
            })}
            color={hostMetricColor(colors, 'memory')}
            points={memory}
            startMs={startMs}
            endMs={endMs}
            gapMs={gapMs}
            max={last.ramTotalMib}
          />
        ]
      : []),
    <MobileHostHistoryChart
      key="slots"
      title={labels.slots}
      caption={
        last.maxWorkers === null
          ? t('fleet.resources.chart.peakRunning', 'peak {{peak}} running', { peak: slotsPeak })
          : t('fleet.resources.chart.peakOf', 'peak {{peak}} of {{total}}', {
              peak: slotsPeak,
              total: last.maxWorkers
            })
      }
      color={hostMetricColor(colors, 'slots')}
      points={slots}
      startMs={startMs}
      endMs={endMs}
      gapMs={gapMs}
      max={Math.max(1, last.maxWorkers ?? slotsPeak + 1, slotsPeak)}
      limit={last.maxWorkers ?? undefined}
    />
  ]
  return (
    <ListGroup>
      {charts.map((chart) => (
        <View key={chart.key} style={{ padding: spacing.md }}>
          {chart}
        </View>
      ))}
    </ListGroup>
  )
}
