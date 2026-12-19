import { Checkbox } from '@/components/ui/checkbox'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import {
  recommendedStorageGib,
  type JoinablePoolForm
} from '../../../../../shared/orchestration/fleet-dashboard/joinable-pool-form'
import type { PoolTextField } from './JoinablePoolOnDemandFields'

/** Persistent storage per pod, what an on-demand pod's volume does when the pod goes, and its size. */
export function JoinablePoolStorageFields({
  form,
  set,
  field,
  recommended
}: {
  form: JoinablePoolForm
  set: (patch: Partial<JoinablePoolForm>) => void
  field: (key: PoolTextField, label: string, hint?: string) => React.JSX.Element
  recommended: (value: string) => string
}): React.JSX.Element {
  const t = useTranslate()
  const onDemand = form.mode === 'on-demand'
  return (
    <>
      <label className="flex items-start gap-2 text-sm">
        <Checkbox
          checked={form.persistentStorage}
          onCheckedChange={(checked) => set({ persistentStorage: checked === true })}
        />
        <span className="grid gap-1">
          <span>{t('fleet.join.pool.persistent', 'Persistent storage per pod')}</span>
          <span className="text-xs text-muted-foreground">
            {onDemand
              ? t(
                  'fleet.join.pool.persistentOnDemandHint',
                  'One volume per workspace’s pod: reattached when its worker starts again, deleted with its host. Off: temporary disk, and a freed pod is cleaned and reused.'
                )
              : t(
                  'fleet.join.pool.persistentHint',
                  'Keeps each pod’s workspaces and agent state on its own volume, so a restarted pod resumes its work in place. Off: pods use temporary disk; a restarted pod starts empty and its work moves to another host.'
                )}
          </span>
        </span>
      </label>
      {form.persistentStorage && onDemand ? (
        <div className="grid gap-1 text-sm">
          <span>{t('fleet.join.pool.volumeOnRetire', 'Volume when a pod goes')}</span>
          <ToggleGroup
            type="single"
            variant="segmented"
            size="xs"
            spacing={1}
            value={form.volumeOnRetire}
            onValueChange={(value) => {
              if (value === 'reuse' || value === 'delete') {
                set({ volumeOnRetire: value })
              }
            }}
          >
            <ToggleGroupItem value="reuse">
              {t('fleet.join.pool.volumeReuse', 'Reuse')}
            </ToggleGroupItem>
            <ToggleGroupItem value="delete">
              {t('fleet.join.pool.volumeDelete', 'Delete')}
            </ToggleGroupItem>
          </ToggleGroup>
          <span className="text-xs text-muted-foreground">
            {`${t(
              'fleet.join.pool.volumeOnRetireHint',
              'Reuse keeps clones for the next pod; Delete frees the disk when a pod goes.'
            )} ${recommended(t('fleet.join.pool.volumeReuse', 'Reuse'))}`}
          </span>
        </div>
      ) : null}
      {form.persistentStorage && !onDemand ? (
        <span className="text-xs text-muted-foreground">
          {t(
            'fleet.join.pool.volumeFixedKept',
            'Fixed pods keep their volumes when they go (StatefulSet retention: Retain).'
          )}
        </span>
      ) : null}
      {form.persistentStorage ? (
        <div className="grid grid-cols-2 gap-3">
          {field(
            'storageGib',
            t('fleet.join.pool.storageSize', 'Size (GiB)'),
            recommended(String(recommendedStorageGib(form)))
          )}
          {field(
            'storageClass',
            t('fleet.join.pool.diskClass', 'Disk class (optional)'),
            t('fleet.join.pool.diskClassHint', 'Empty: the cluster default.')
          )}
        </div>
      ) : null}
    </>
  )
}
