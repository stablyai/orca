import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../../shared/orchestration/hosts/host-resources-contract'
import type { JoinablePoolDetails } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import type { PoolManagerPod } from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { onDemandSettings } from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import { FleetMeter } from '../FleetMeter'

type T = ReturnType<typeof useTranslate>

function podStateLabel(t: T, state: PoolManagerPod['state']): string {
  switch (state) {
    case 'busy':
      return t('fleet.join.ondemand.podBusy', 'busy')
    case 'idle':
      return t('fleet.join.ondemand.podIdle', 'idle (warm)')
    case 'starting':
      return t('fleet.join.ondemand.podStarting', 'starting')
    case 'waiting-room':
      return t('fleet.join.ondemand.podNoRoom', 'waiting for cluster room')
    case 'failed':
      return t('fleet.join.ondemand.podFailed', 'failed')
  }
}

/** Agents running and agent slots over the pool's live pods (failed ones aside). */
function podSlotTotals(pods: readonly PoolManagerPod[]): {
  used: number
  total: number
  pods: number
} {
  const live = pods.filter((pod) => pod.state !== 'failed' && pod.slots)
  return {
    used: live.reduce((sum, pod) => sum + (pod.agents ?? 0), 0),
    total: live.reduce((sum, pod) => sum + (pod.slots ?? 0), 0),
    pods: live.length
  }
}

/** An on-demand pool: its manager, its pods with their size, and the starts waiting for one. */
export function OnDemandPoolStatus({
  details
}: {
  details: JoinablePoolDetails
}): React.JSX.Element {
  const t = useTranslate()
  const manager = details.manager ?? null
  const settings = onDemandSettings(details.pool)
  const counts = manager?.counts ?? {
    busy: 0,
    idle: 0,
    starting: 0,
    max: settings.maxPods,
    queued: 0
  }
  const total = counts.busy + counts.idle + counts.starting
  const slots = podSlotTotals(manager?.pods ?? [])
  return (
    <div className="mt-2 grid gap-2" data-fleet-on-demand-pool={details.pool.name}>
      <p className="text-xs">
        <span className={manager?.connected ? 'text-status-success' : 'text-status-warning-text'}>
          {manager?.connected
            ? t('fleet.join.ondemand.managerUp', 'Manager connected')
            : t(
                'fleet.join.ondemand.managerDown',
                'Manager not joined yet: run the install command'
              )}
        </span>
        {manager?.lastError && manager.connected ? (
          <span className="text-status-warning-text"> · {manager.lastError}</span>
        ) : null}
      </p>
      <FleetMeter
        label={t('fleet.join.ondemand.pods', 'Pods')}
        used={total}
        limit={counts.max}
        text={t(
          'fleet.join.ondemand.counts',
          '{{busy}} busy · {{idle}} idle (warm) · {{starting}} starting · max {{max}}',
          counts
        )}
      />
      {slots.total > 0 ? (
        <FleetMeter
          label={t('fleet.join.ondemand.agentSlots', 'Agents')}
          used={slots.used}
          limit={slots.total}
          text={t(
            'fleet.join.ondemand.slotCounts',
            '{{used}} running · {{free}} free on {{pods}} pod(s)',
            { used: slots.used, free: Math.max(0, slots.total - slots.used), pods: slots.pods }
          )}
        />
      ) : null}
      {counts.queued > 0 ? (
        <p className="text-xs text-status-warning-text">
          {t('fleet.join.ondemand.queued', '{{n}} start(s) waiting for a pod', {
            n: counts.queued
          })}
        </p>
      ) : null}
      {manager && manager.pods.length > 0 ? (
        <ul className="grid gap-0.5 text-xs">
          {manager.pods.map((pod) => (
            <li key={pod.name} className="flex min-w-0 gap-2">
              <span className="min-w-0 flex-1 truncate font-mono" title={pod.name}>
                {pod.name}
              </span>
              <span className="text-muted-foreground">
                {t('fleet.join.ondemand.podSize', '{{cpu}} CPU · {{ram}}', {
                  cpu: pod.size.cpu,
                  ram: formatMib(pod.size.memoryMib)
                })}
              </span>
              {pod.slots ? (
                <span
                  className="text-muted-foreground tabular-nums"
                  data-fleet-pod-slots={`${pod.agents ?? 0}/${pod.slots}`}
                >
                  {t('fleet.join.ondemand.podSlots', '{{used}}/{{slots}} agents', {
                    used: pod.agents ?? 0,
                    slots: pod.slots
                  })}
                </span>
              ) : null}
              <span
                className={
                  pod.state === 'failed' || pod.problem
                    ? 'text-status-warning-text'
                    : 'text-muted-foreground'
                }
                title={pod.problem ?? undefined}
              >
                {podStateLabel(t, pod.state)}
                {pod.problem && pod.state !== 'waiting-room' ? ` · ${pod.problem}` : ''}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
