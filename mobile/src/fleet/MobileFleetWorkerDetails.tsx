import { useMemo } from 'react'
import { SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type {
  FleetHost,
  FleetSnapshot
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { fleetAge } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { groupFleetWorkers } from '../../../src/shared/orchestration/fleet-dashboard/fleet-worker-groups'
import type { JoinedWorker } from '../../../src/shared/orchestration/worker-join/worker-join-contract'
import type { MobileFleetActions } from './use-mobile-fleet-actions'
import { MobileFleetHosts } from './MobileFleetLists'

/** Every worker of this coordinator in full (room, load, dispatches), machines first, then pods. */
export function MobileFleetWorkerDetails({
  snapshot,
  hostName,
  joined,
  actions
}: {
  snapshot: FleetSnapshot
  hostName: string
  joined: JoinedWorker[] | null
  actions: MobileFleetActions
}) {
  const t = useMobileTranslation()
  const nowMs = Date.parse(snapshot.at)
  const { hosts, facts } = useMemo(() => {
    const tree = groupFleetWorkers(snapshot.hosts.items, snapshot.pools.items, joined ?? [])
    const entries = [...tree.machines, ...tree.pooled].flatMap((group) => group.entries)
    return {
      hosts: entries.map((entry) => entry.host),
      facts: new Map(entries.map((entry) => [entry.host.environmentId, entry]))
    }
  }, [joined, snapshot])
  const details = (host: FleetHost): string[] => {
    const entry = facts.get(host.environmentId)
    const machine = host.facts?.machineName ?? null
    return [
      entry?.pool ? t('fleet.join.workers.pool', 'pool {{name}}', { name: entry.pool }) : null,
      machine && machine !== host.name
        ? t('fleet.tree.onMachine', 'on {{name}}', { name: machine })
        : null,
      entry?.joined
        ? t('fleet.join.workers.joined', 'joined {{age}}', {
            age: fleetAge(t, entry.joined.joinedAt, nowMs)
          })
        : null
    ].filter((part): part is string => part !== null)
  }
  return (
    <>
      <SectionHeader
        title={t('fleet.pools.workersOf', 'Workers of {{name}}', { name: hostName })}
      />
      <MobileFleetHosts
        hosts={hosts}
        nowMs={nowMs}
        actions={actions}
        details={details}
        first={false}
      />
    </>
  )
}
