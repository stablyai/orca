import { Boxes, Monitor, Server } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  fleetGroupLoad,
  type FleetWorkerEntry,
  type FleetWorkerGroup,
  type FleetWorkerTree
} from '../../../../shared/orchestration/fleet-dashboard/fleet-worker-groups'

/** A coordinator's workers in two parts, VMs and machines then Kubernetes and pools, each grouped
 *  by machine or pool; renderEntry draws one worker (a compact row or a full card). Remote hosts
 *  only follow under Hosts, drawn by renderRemote, with no worker rows. */
export function FleetWorkerGroups({
  tree,
  renderEntry,
  renderRemote,
  listClassName = 'space-y-1'
}: {
  tree: FleetWorkerTree
  renderEntry: (entry: FleetWorkerEntry) => React.JSX.Element
  renderRemote?: (entry: FleetWorkerEntry) => React.JSX.Element
  listClassName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const machineCount = tree.machines.reduce((n, g) => n + g.entries.length, 0)
  const pooledCount = tree.pooled.reduce((n, g) => n + g.entries.length, 0)
  return (
    <div className="space-y-3">
      <FleetWorkerPart
        icon={<Server className="size-3.5" />}
        title={t('fleet.tree.machines', 'VMs and machines ({{n}})', { n: machineCount })}
        empty={t('fleet.tree.noMachines', 'No machine works for this coordinator yet.')}
        groups={tree.machines}
        renderEntry={renderEntry}
        listClassName={listClassName}
      />
      <FleetWorkerPart
        icon={<Boxes className="size-3.5" />}
        title={t('fleet.tree.kubernetes', 'Kubernetes and pools ({{n}})', { n: pooledCount })}
        empty={t('fleet.tree.noPods', 'No pod or pool member works for this coordinator yet.')}
        groups={tree.pooled}
        renderEntry={renderEntry}
        listClassName={listClassName}
      />
      {renderRemote && tree.remote.length > 0 ? (
        <section className="space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <Monitor className="size-3.5" />
            {t('fleet.tree.remoteHosts', 'Hosts, not workers ({{n}})', { n: tree.remote.length })}
          </h4>
          <ul className={listClassName}>{tree.remote.map(renderRemote)}</ul>
        </section>
      ) : null}
    </div>
  )
}

function FleetWorkerPart({
  icon,
  title,
  empty,
  groups,
  renderEntry,
  listClassName
}: {
  icon: React.JSX.Element
  title: string
  empty: string
  groups: FleetWorkerGroup[]
  renderEntry: (entry: FleetWorkerEntry) => React.JSX.Element
  listClassName: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="space-y-1.5">
      <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        {icon}
        {title}
      </h4>
      {groups.length === 0 ? <p className="text-xs text-muted-foreground">{empty}</p> : null}
      {groups.map((group) => (
        <div key={group.key} className="space-y-1">
          {group.kind === 'pooled' || group.entries.length > 1 ? (
            <p className="text-xs text-muted-foreground">
              {group.kind === 'pooled'
                ? t('fleet.tree.pool', 'Pool {{name}} · {{n}} members · {{load}} running', {
                    name: group.label,
                    n: group.entries.length,
                    load: fleetGroupLoad(group)
                  })
                : t('fleet.tree.machine', '{{name}} · {{n}} servers on one machine', {
                    name: group.label,
                    n: group.entries.length
                  })}
            </p>
          ) : null}
          <ul className={listClassName}>{group.entries.map(renderEntry)}</ul>
        </div>
      ))}
    </section>
  )
}
