import { useTranslate } from '@/i18n/use-translate'
import type { JoinablePoolForm } from '../../../../../shared/orchestration/fleet-dashboard/joinable-pool-form'

export type PoolTextField = Exclude<
  keyof JoinablePoolForm,
  'trust' | 'persistentStorage' | 'mode' | 'volumeOnRetire'
>

type FieldRenderer = (
  key: PoolTextField,
  label: string,
  hint?: string,
  placeholder?: string
) => React.JSX.Element

/** On-demand pods: warm pods and the pool's limit up front, per-pod and total caps under Advanced. */
export function OnDemandMainFields({
  field,
  recommended
}: {
  field: FieldRenderer
  recommended: (value: string) => string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid grid-cols-2 gap-3">
      {field(
        'minIdle',
        t('fleet.join.ondemand.minIdle', 'Min free agent slots'),
        `${t('fleet.join.ondemand.minIdleHint', 'Free agent slots kept ready, on running pods first and else on warm pods, so a start takes seconds. 0: a pod per start only.')} ${recommended('1')}`
      )}
      {field(
        'maxPods',
        t('fleet.join.ondemand.maxPods', 'Max pods'),
        `${t('fleet.join.ondemand.maxPodsHint', 'Busy and idle together; more starts wait in a queue.')} ${recommended('5')}`
      )}
    </div>
  )
}

export function OnDemandAdvancedFields({ field }: { field: FieldRenderer }): React.JSX.Element {
  const t = useTranslate()
  const none = t('fleet.join.ondemand.none', 'none')
  return (
    <div className="grid gap-3">
      <div className="grid gap-1 text-sm">
        <span>{t('fleet.join.ondemand.maxSize', 'Largest pod one start may ask for')}</span>
        <div className="grid grid-cols-3 gap-3">
          {field('maxCpu', t('fleet.join.pool.cpuPerPod', 'CPU'), undefined, none)}
          {field('maxMemoryGib', t('fleet.join.pool.memory', 'RAM (GiB)'), undefined, none)}
          {field('maxDiskGib', t('fleet.join.ondemand.disk', 'Disk (GiB)'), undefined, none)}
        </div>
        <span className="text-xs text-muted-foreground">
          {t(
            'fleet.join.ondemand.maxSizeHint',
            'A start asks with --cpu/--ram/--disk, else what that kind of work used lately, else the default size; never more than this.'
          )}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {field(
          'totalCpu',
          t('fleet.join.ondemand.totalCpu', 'Total CPU (all pods)'),
          undefined,
          none
        )}
        {field(
          'totalMemoryGib',
          t('fleet.join.ondemand.totalMemory', 'Total RAM (GiB)'),
          undefined,
          none
        )}
      </div>
      {field(
        'idleTimeoutMinutes',
        t('fleet.join.ondemand.idleTimeout', 'Idle timeout (minutes)'),
        t(
          'fleet.join.ondemand.idleTimeoutHint',
          'A worker kept open with nothing running loses its pod after this long; reopening it starts a new one (its volume comes back with persistent storage). 0: never. Recommended: 30'
        )
      )}
    </div>
  )
}

/** Opt-in: heavy work gets a pod of at least this size instead of a default or warm one. */
export function OnDemandHeavyPodFields({ field }: { field: FieldRenderer }): React.JSX.Element {
  const t = useTranslate()
  const off = t('fleet.join.ondemand.heavyOff', 'off')
  return (
    <div className="grid gap-1 text-sm">
      <span>{t('fleet.join.ondemand.heavySize', 'Heavy pod size (optional)')}</span>
      <div className="grid grid-cols-3 gap-3">
        {field('heavyCpu', t('fleet.join.pool.cpuPerPod', 'CPU'), undefined, off)}
        {field('heavyMemoryGib', t('fleet.join.pool.memory', 'RAM (GiB)'), undefined, off)}
        {field('heavyDiskGib', t('fleet.join.ondemand.disk', 'Disk (GiB)'), undefined, off)}
      </div>
      <span className="text-xs text-muted-foreground">
        {t(
          'fleet.join.ondemand.heavySizeHint',
          'Heavy work (heavy builds and agents) gets its own pod of at least this size, never a default or warm one; it counts against max pods and the totals. Empty: heavy work is sized like any other.'
        )}
      </span>
    </div>
  )
}
