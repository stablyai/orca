import { Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../../shared/orchestration/hosts/host-resources-contract'
import type { JoinablePoolDetails } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import { FleetMeter } from '../FleetMeter'
import type { WorkerJoin } from './use-worker-join'
import type { WorkerJoinDialogs } from './worker-join-dialog-state'
import { JoinablePoolActions } from './JoinablePoolActions'
import { OnDemandPoolStatus } from './OnDemandPoolStatus'
import {
  podSlots,
  poolMode
} from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'

import { FleetHistorySection } from '../FleetHistorySection'
/** A joinable pool: its seats, pod size and image, and how to install it. */
export function JoinablePoolCard({
  details,
  join,
  dialogs
}: {
  details: JoinablePoolDetails
  join: WorkerJoin
  dialogs: WorkerJoinDialogs
}): React.JSX.Element {
  const t = useTranslate()
  const { pool, coordinator } = details
  const onDemand = poolMode(pool) === 'on-demand'
  // The running chart's agentsPerPod counts for on-demand pods; the pool's own setting wins.
  const agentsLimit = onDemand
    ? (pool.memberMaxWorkers ?? details.manager?.chart?.agentsPerPod ?? null)
    : pool.memberMaxWorkers
  const rows: [string, string][] = [
    [
      t('fleet.join.card.coordinator', 'Coordinator'),
      `${coordinator.addresses.join(', ')} : ${coordinator.port}`
    ],
    [t('fleet.join.pool.namespace', 'Namespace'), pool.namespace],
    [t('fleet.join.pool.image', 'Image'), pool.image],
    [
      onDemand
        ? t('fleet.join.card.defaultPodSize', 'Default pod')
        : t('fleet.join.card.podSize', 'Per pod'),
      onDemand && agentsLimit !== null
        ? t(
            'fleet.join.card.onDemandAgents',
            '{{cpu}} CPU · {{ram}} RAM · {{agents}} agents per pod',
            {
              cpu: pool.size.cpu,
              ram: formatMib(pool.size.memoryMib),
              agents: podSlots(pool.size, agentsLimit)
            }
          )
        : t('fleet.join.card.podSizeText', '{{cpu}} CPU · {{ram}} RAM · agents: {{agents}}', {
            cpu: pool.size.cpu,
            ram: formatMib(pool.size.memoryMib),
            agents:
              agentsLimit === null
                ? t('fleet.join.card.agentsNoLimit', 'no limit')
                : String(agentsLimit)
          })
    ],
    [
      t('fleet.join.card.disk', 'Disk'),
      pool.persistentStorage === false
        ? t('fleet.join.card.diskTemporary', 'temporary (a restarted pod starts empty)')
        : `${pool.storageGib} GiB${pool.storageClass ? ` · ${pool.storageClass}` : ''}`
    ]
  ]
  return (
    <section className="rounded-lg border border-border p-3" data-fleet-joinable-pool={pool.name}>
      <header className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {pool.name}
          <span className="font-normal text-muted-foreground">
            {' · '}
            {onDemand
              ? t('fleet.join.card.onDemand', 'on demand')
              : t('fleet.join.card.joinable', 'joinable')}
          </span>
        </h3>
        {(details.needsHelmUpgrade?.length ?? 0) > 0 ? (
          <span className="rounded bg-status-warning-background px-1.5 py-0.5 text-[11px] text-status-warning-text">
            {t('fleet.join.card.needsHelm', 'Needs helm upgrade')}
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('fleet.join.card.edit', 'Edit pool')}
          onClick={() => dialogs.open({ kind: 'editPool', pool })}
        >
          <Pencil className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('fleet.join.deletePoolDialog.confirm', 'Delete pool')}
          onClick={() => dialogs.open({ kind: 'deletePool', pool: pool.name })}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </header>
      {onDemand ? <OnDemandPoolStatus details={details} /> : null}
      <div className={onDemand ? 'hidden' : 'mt-2'}>
        <FleetMeter
          label={t('fleet.join.card.seats', 'Seats')}
          used={details.members}
          limit={pool.maxMembers}
          text={
            details.members === 0
              ? t('fleet.join.card.waiting', 'Waiting for members (0/{{max}})', {
                  max: pool.maxMembers
                })
              : t('fleet.host.workersOf', '{{n}} of {{max}}', {
                  n: details.members,
                  max: pool.maxMembers
                })
          }
        />
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate font-mono" title={value}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <JoinablePoolActions details={details} join={join} />
      <FleetHistorySection scope={{ kind: 'pool', pool: pool.name }} />
    </section>
  )
}
