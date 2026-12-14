import { Text, View } from 'react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { spacing, typography } from '../theme/mobile-theme'
import { formatMib } from '../../../src/shared/orchestration/hosts/host-resources-contract'
import type {
  FleetEvent,
  FleetHost,
  FleetPool,
  FleetProjectLimit
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  fleetAge,
  fleetHostLastSeenAt,
  fleetEventText,
  fleetHostStateLabel,
  fleetHostStateReason
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  fleetUsageLine,
  fleetWorkerAccountText,
  fleetWorkerStateText
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-worker-text'
import { queuedMoveText } from '../../../src/shared/orchestration/fleet-dashboard/fleet-queued-move'
import type { MobileFleetActions } from './use-mobile-fleet-actions'
import { fleetStateColor } from './fleet-state-color'

/** One group per host: its state, room and workers; tapping opens its actions. */
export function MobileFleetHosts({
  hosts,
  nowMs,
  actions,
  details,
  first = true
}: {
  hosts: FleetHost[]
  nowMs: number
  actions: MobileFleetActions
  /** More facts for a host's first row, such as its pool or machine. */
  details?: (host: FleetHost) => string[]
  /** The first header starts the screen. */
  first?: boolean
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const na = t('fleet.notAvailable', 'not available')
  return (
    <>
      {hosts.map((host, index) => {
        const self = host.environmentId === 'local'
        const reason = fleetHostStateReason(t, host)
        const budget = host.room?.policy.workerRamMib ?? null
        return (
          <View key={host.environmentId}>
            <SectionHeader
              first={first && index === 0}
              title={self ? t('fleet.coordinator.selfTitle', 'This coordinator') : host.name}
            />
            <ListGroup>
              <ListRow
                title={fleetHostStateLabel(t, host) + (reason ? ` · ${reason}` : '')}
                valueColor={fleetStateColor(colors, host)}
                subtitle={[
                  t('fleet.host.lastSeen', 'last seen {{age}}', {
                    age: fleetAge(t, fleetHostLastSeenAt(host), nowMs)
                  }),
                  t('fleet.host.version', 'Orca {{version}}', {
                    version: host.facts?.appVersion ?? na
                  }),
                  host.drain ? t('fleet.host.draining', 'Draining') : null,
                  ...(details?.(host) ?? [])
                ]
                  .filter((part): part is string => part !== null)
                  .join(' · ')}
                navigates={!self}
                onPress={self ? undefined : () => actions.setSheet({ kind: 'host', host })}
              />
              <ListRow
                title={t('fleet.host.workerRam', 'Worker RAM')}
                value={
                  host.room
                    ? budget !== null
                      ? t('fleet.host.ofBudget', '{{used}} of {{limit}}', {
                          used: formatMib(host.room.committedRamMib),
                          limit: formatMib(budget)
                        })
                      : t('fleet.host.noBudget', '{{used}}, no budget set', {
                          used: formatMib(host.room.committedRamMib)
                        })
                    : na
                }
              />
              <ListRow
                title={t('fleet.host.usage', 'Usage')}
                value={fleetUsageLine(t, host) ?? na}
              />
              <ListRow
                title={t('fleet.host.workers', 'Workers')}
                value={
                  host.maxWorkers !== null
                    ? t('fleet.host.workersOf', '{{n}} of {{max}}', {
                        n: host.load,
                        max: host.maxWorkers
                      })
                    : String(host.load)
                }
              />
              {host.workers.map((worker) => (
                <ListRow
                  key={worker.dispatchId}
                  title={worker.title ?? t('bots.chats.untitledWorker', 'Worker')}
                  subtitle={[
                    fleetWorkerStateText(t, worker),
                    worker.queuedMove ? queuedMoveText(t, worker.queuedMove) : null,
                    worker.account ? fleetWorkerAccountText(t, worker.account) : null
                  ]
                    .filter((part): part is string => part !== null)
                    .join(' · ')}
                  navigates
                  onPress={() => actions.setSheet({ kind: 'worker', host, worker })}
                />
              ))}
              {host.jobs.map((job) => (
                <ListRow
                  key={job.jobId}
                  title={job.command}
                  subtitleMono
                  value={
                    job.seeding
                      ? t('fleet.job.seeding', 'job cloning {{repo}}', { repo: job.seeding })
                      : t('fleet.job.state', 'job {{state}}', { state: job.state })
                  }
                />
              ))}
            </ListGroup>
          </View>
        )
      })}
    </>
  )
}

/** One group per pool: members, waiting starts, budget and quota room. */
export function MobileFleetPools({
  pools,
  projects,
  nowMs,
  actions,
  first = true
}: {
  pools: FleetPool[]
  projects: FleetProjectLimit[]
  nowMs: number
  actions: MobileFleetActions
  /** The first header starts the screen. */
  first?: boolean
}) {
  const t = useMobileTranslation()
  const na = t('fleet.notAvailable', 'not available')
  return (
    <>
      {pools.map((pool, index) => (
        <View key={pool.pool.name}>
          <SectionHeader
            first={first && index === 0}
            title={t('fleet.pool.title', 'Pool {{name}}', { name: pool.pool.name })}
          />
          <ListGroup>
            <ListRow
              title={t('fleet.pool.members', '{{n}} of {{max}} members', {
                n: pool.members.length,
                max: pool.pool.maxMembers
              })}
              subtitle={
                pool.waiting.length > 0
                  ? t('fleet.pool.waiting', '{{n}} starts waiting, oldest {{age}}', {
                      n: pool.waiting.length,
                      age: fleetAge(t, pool.waiting[0], nowMs)
                    })
                  : undefined
              }
            />
            <ListRow
              title={t('fleet.pool.quota', 'Quota room')}
              subtitle={
                pool.headroomError
                  ? t('fleet.pool.quotaError', 'not read: {{reason}}', {
                      reason: pool.headroomError
                    })
                  : pool.headroom
                    ? t(
                        'fleet.pool.quotaText',
                        'memory {{memory}}, {{cpu}} CPUs, {{pods}} pods left ({{age}})',
                        {
                          memory:
                            pool.headroom.memoryMib === null
                              ? na
                              : formatMib(pool.headroom.memoryMib),
                          cpu: pool.headroom.cpu ?? na,
                          pods: pool.headroom.pods ?? na,
                          age: fleetAge(t, pool.headroomAt, nowMs)
                        }
                      )
                    : t('fleet.pool.noQuota', 'no namespace quota read')
              }
            />
            {pool.members.map((member) => (
              <ListRow
                key={member.instanceId}
                title={member.instanceId}
                subtitleMono
                subtitle={member.sizeClass ?? na}
                value={member.state}
              />
            ))}
            <ListRow
              title={t('fleet.action.suspendIdle', 'Suspend idle')}
              accent
              onPress={() => actions.setSheet({ kind: 'suspend', pool })}
            />
          </ListGroup>
        </View>
      ))}
      {projects.length > 0 ? (
        <View>
          <SectionHeader title={t('fleet.projects.title', 'Project limits')} />
          <ListGroup>
            {projects.map((project) => (
              <ListRow
                key={project.projectKey}
                title={
                  project.projectKey.split(/[/:]/).findLast((part) => part !== '') ??
                  project.projectKey
                }
                value={t('fleet.host.workersOf', '{{n}} of {{max}}', {
                  n: project.running,
                  max: project.maxWorkers
                })}
                navigates
                onPress={() => actions.setSheet({ kind: 'project', project })}
              />
            ))}
          </ListGroup>
        </View>
      ) : null}
    </>
  )
}

/** The fleet log, newest first. */
export function MobileFleetEvents({ events, locale }: { events: FleetEvent[]; locale: string }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  if (events.length === 0) {
    return (
      <Text style={styles.empty}>
        {t('fleet.events.empty', 'Nothing has happened in the fleet yet.')}
      </Text>
    )
  }
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  return (
    <ListGroup>
      {events.map((event) => (
        <ListRow
          key={event.id}
          title={fleetEventText(t, event)}
          wrapTitle
          value={time.format(new Date(event.at))}
        />
      ))}
    </ListGroup>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  empty: { color: colors.textSecondary, fontSize: typography.bodySize, padding: spacing.lg }
}))
