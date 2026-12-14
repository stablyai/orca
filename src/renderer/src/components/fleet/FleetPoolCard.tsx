import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../shared/orchestration/hosts/host-resources-contract'
import {
  fleetPoolMemberView,
  fleetPoolRequested,
  type FleetPoolMemberView
} from '../../../../shared/orchestration/fleet-dashboard/fleet-pool-members'
import type {
  FleetHost,
  FleetPool
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  fleetAge,
  type FleetTranslate
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { FleetMeter } from './FleetMeter'
import { FleetHistorySection } from './FleetHistorySection'
import type { FleetActions } from './use-fleet-actions'

function memberLabel(t: FleetTranslate, view: FleetPoolMemberView): string {
  switch (view) {
    case 'running':
      return t('fleet.member.running', 'running')
    case 'warm':
      return t('fleet.member.warm', 'warm')
    case 'starting':
      return t('fleet.member.starting', 'starting')
    case 'suspended':
      return t('fleet.member.suspended', 'suspended')
    case 'removing':
      return t('fleet.member.removing', 'removing')
    case 'failed':
      return t('fleet.member.failed', 'failed')
  }
}

export function FleetPoolCard({
  pool,
  hosts,
  nowMs,
  actions
}: {
  pool: FleetPool
  hosts: FleetHost[]
  nowMs: number
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const na = t('fleet.notAvailable', 'not available')
  const budget = pool.pool.budget
  const use = fleetPoolRequested(pool)
  const room = pool.headroom
  const sizes = Object.entries(pool.pool.sizes ?? {})
  return (
    <section className="rounded-lg border border-border p-3" aria-label={pool.pool.name}>
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">
          {t('fleet.pool.title', 'Pool {{name}}', { name: pool.pool.name })}
        </h3>
        <span className="text-xs text-muted-foreground">
          {t('fleet.pool.members', '{{n}} of {{max}} members', {
            n: pool.members.length,
            max: pool.pool.maxMembers
          })}
          {pool.waiting.length > 0
            ? ` · ${t('fleet.pool.waiting', '{{n}} starts waiting, oldest {{age}}', {
                n: pool.waiting.length,
                age: fleetAge(t, pool.waiting[0], nowMs)
              })}`
            : ''}
        </span>
        <div className="ml-auto flex gap-1">
          <Button variant="ghost" size="xs" onClick={() => actions.askPoolBudget(pool)}>
            {t('fleet.action.poolSettings', 'Settings…')}
          </Button>
          <Button variant="ghost" size="xs" onClick={() => actions.askSuspendIdle(pool)}>
            {t('fleet.action.suspendIdle', 'Suspend idle')}
          </Button>
        </div>
      </header>
      <div className="mt-3 space-y-1.5">
        <FleetMeter
          label={t('fleet.pool.budgetMemory', 'Budget memory')}
          used={use.memoryMib}
          limit={budget?.memoryMib ?? null}
          text={
            budget?.memoryMib
              ? t('fleet.host.ofBudget', '{{used}} of {{limit}}', {
                  used: formatMib(use.memoryMib),
                  limit: formatMib(budget.memoryMib)
                })
              : t('fleet.pool.noBudget', 'no budget set')
          }
        />
        <FleetMeter
          label={t('fleet.pool.budgetPods', 'Budget pods')}
          used={use.pods}
          limit={budget?.maxPods ?? null}
          text={
            budget?.maxPods
              ? `${use.pods} / ${budget.maxPods}`
              : t('fleet.pool.noBudget', 'no budget set')
          }
        />
        <FleetMeter
          label={t('fleet.pool.quota', 'Quota room')}
          used={null}
          limit={null}
          text={
            pool.headroomError
              ? t('fleet.pool.quotaError', 'not read: {{reason}}', { reason: pool.headroomError })
              : room
                ? t(
                    'fleet.pool.quotaText',
                    'memory {{memory}}, {{cpu}} CPUs, {{pods}} pods left ({{age}})',
                    {
                      memory: room.memoryMib === null ? na : formatMib(room.memoryMib),
                      cpu: room.cpu ?? na,
                      pods: room.pods ?? na,
                      age: fleetAge(t, pool.headroomAt, nowMs)
                    }
                  )
                : t('fleet.pool.noQuota', 'no namespace quota read')
          }
        />
        <FleetMeter
          label={t('fleet.pool.sizes', 'Sizes')}
          used={null}
          limit={null}
          text={
            sizes.length > 0
              ? sizes
                  .map(
                    ([weight, size]) => `${weight} ${size.cpu} CPU / ${formatMib(size.memoryMib)}`
                  )
                  .join(' · ')
              : na
          }
        />
      </div>
      <ul className="mt-3 space-y-1 border-t border-border pt-2 text-xs">
        {pool.members.map((member) => {
          const host = hosts.find((h) => h.environmentId === member.environmentId)
          const facts = host?.lease?.evidence?.facts
          return (
            <li key={member.instanceId} className="flex flex-wrap gap-x-2">
              <span className="font-mono">{member.instanceId}</span>
              <span>{memberLabel(t, fleetPoolMemberView(member, host))}</span>
              <span className="text-muted-foreground">
                {[
                  member.sizeClass ?? na,
                  t('fleet.pool.node', 'node {{node}}', { node: facts?.node || na }),
                  t('fleet.pool.restarts', 'restarts {{n}}', { n: facts?.restarts ?? na }),
                  t('fleet.pool.storage', 'storage {{kind}}', { kind: facts?.storageKind ?? na })
                ].join(' · ')}
              </span>
            </li>
          )
        })}
      </ul>
      <FleetHistorySection scope={{ kind: 'pool', pool: pool.pool.name }} />
    </section>
  )
}
