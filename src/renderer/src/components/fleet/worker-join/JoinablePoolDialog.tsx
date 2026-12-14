import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { FleetDialogFrame } from '../FleetDialogFrame'
import { FleetWorkerLimitField } from '../FleetWorkerLimitField'
import { podSlots } from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import type { JoinablePool } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import {
  OnDemandAdvancedFields,
  OnDemandHeavyPodFields,
  OnDemandMainFields,
  type PoolTextField
} from './JoinablePoolOnDemandFields'
import { JoinablePoolStorageFields } from './JoinablePoolStorageFields'
import {
  POD_SIZE_KEYS,
  POD_SIZE_PRESETS,
  joinablePoolEditImpact,
  joinablePoolFormDefaults,
  joinablePoolFormOf,
  formPodSize,
  podSizePresetOf,
  readJoinablePoolForm,
  workerImageVersionMismatch,
  type JoinablePoolForm,
  type PodSizePreset
} from '../../../../../shared/orchestration/fleet-dashboard/joinable-pool-form'
import { trustTierLabel } from './worker-join-labels'
import { FLEET_TRUST_CHOICES } from '../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import type { WorkerJoin } from './use-worker-join'

type TextField = PoolTextField

/** A pool whose pods deploy themselves (the helm chart) and join with its link; `pool`: edit it. */
export function JoinablePoolDialog({
  join,
  pool,
  onClose
}: {
  join: WorkerJoin
  pool?: JoinablePool
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const workerImage = join.image?.workerImage ?? null
  const [typed, setForm] = useState<JoinablePoolForm>(() =>
    pool ? joinablePoolFormOf(pool) : joinablePoolFormDefaults(null)
  )
  // null: the worker image, which may arrive after the dialog opened; a typed one overrides it.
  const [imageEdit, setImageEdit] = useState<string | null>(pool ? pool.image : null)
  const form = { ...typed, image: imageEdit ?? workerImage?.image ?? '' }
  const [busy, setBusy] = useState(false)
  const [limited, setLimited] = useState(typed.agentsPerPod.trim() !== '')
  // Ticked with no number would save as no limit.
  const limitMissing = limited && form.agentsPerPod.trim() === ''
  const read = readJoinablePoolForm(form)
  const onDemand = form.mode === 'on-demand'
  const impact = pool && read.ok ? joinablePoolEditImpact(pool, read.pool) : null
  const set = (patch: Partial<JoinablePoolForm>): void => setForm((prev) => ({ ...prev, ...patch }))
  const preset = podSizePresetOf(form)
  const mismatch = workerImageVersionMismatch(
    form.image,
    workerImage,
    join.image?.coordinatorVersion ?? null
  )
  const field = (
    key: TextField,
    label: string,
    hint?: string,
    placeholder?: string
  ): React.JSX.Element => (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <Input
        value={form[key]}
        placeholder={placeholder}
        disabled={!!pool && (key === 'name' || key === 'namespace')}
        aria-invalid={!read.ok && read.field === fieldOfSchema(key) ? true : undefined}
        onChange={(event) =>
          key === 'image' ? setImageEdit(event.target.value) : set({ [key]: event.target.value })
        }
      />
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  )
  const recommended = (value: string): string =>
    t('fleet.join.pool.recommended', 'Recommended: {{value}}', { value })
  return (
    <FleetDialogFrame
      title={
        pool
          ? t('fleet.join.pool.editTitle', 'Edit pool {{name}}', { name: pool.name })
          : t('fleet.join.pool.title', 'Create joinable pool')
      }
      description={
        pool
          ? editDescription(t, impact)
          : onDemand
            ? t(
                'fleet.join.pool.onDemandAgentsDescription',
                'The chart installs a small manager that makes pods as agents need them, a few agents per pod, and deletes a pod once its agents ended. Warm pods make starts fast.'
              )
            : t(
                'fleet.join.pool.podsDescription',
                'The chart runs pods where you deploy it; each pod joins this coordinator as one worker host. Agents go to pods with free RAM, CPU and disk for them.'
              )
      }
      confirmLabel={
        pool ? t('fleet.join.pool.save', 'Save') : t('fleet.join.pool.confirm', 'Create pool')
      }
      busy={busy}
      disabled={!read.ok || limitMissing}
      onClose={onClose}
      onConfirm={() => {
        if (!read.ok || limitMissing) {
          return
        }
        setBusy(true)
        void (pool ? join.updatePool(read.pool) : join.createPool(read.pool)).then((created) => {
          setBusy(false)
          if (created) {
            onClose()
          }
        })
      }}
    >
      <div className="scrollbar-sleek grid max-h-[60vh] gap-3 overflow-y-auto pr-1">
        {field(
          'name',
          t('fleet.join.pool.name', 'Name'),
          t('fleet.join.pool.nameHint', 'Lowercase letters, digits and dashes.')
        )}
        <div className="grid gap-1 text-sm">
          <span>{t('fleet.join.pool.mode', 'Pods')}</span>
          <ToggleGroup
            type="single"
            variant="segmented"
            size="xs"
            spacing={1}
            disabled={!!pool}
            value={form.mode}
            onValueChange={(value) => {
              if (value === 'on-demand' || value === 'fixed') {
                set({ mode: value })
              }
            }}
          >
            <ToggleGroupItem value="on-demand">
              {t('fleet.join.pool.modeOnDemandKind', 'On demand (pods made per agent)')}
            </ToggleGroupItem>
            <ToggleGroupItem value="fixed">
              {t('fleet.join.pool.modeFixedKind', 'Fixed pods (StatefulSet)')}
            </ToggleGroupItem>
          </ToggleGroup>
          <span className="text-xs text-muted-foreground">
            {`${poolKindHint(t, onDemand)} ${recommended(
              t('fleet.join.pool.modeOnDemandKind', 'On demand (pods made per agent)')
            )}`}
          </span>
        </div>
        {onDemand ? (
          <OnDemandMainFields field={field} recommended={recommended} />
        ) : (
          field(
            'maxMembers',
            t('fleet.join.pool.pods', 'Pods'),
            `${t('fleet.join.pool.podsHint', 'How many pods the chart runs. Each pod joins as one worker host.')} ${recommended('3')}`
          )
        )}
        <div className="grid gap-1 text-sm">
          <span>
            {onDemand
              ? t('fleet.join.pool.defaultPodSize', 'Default pod size')
              : t('fleet.join.pool.podSize', 'Pod size')}
          </span>
          <ToggleGroup
            type="single"
            variant="segmented"
            size="xs"
            spacing={1}
            value={preset ?? ''}
            onValueChange={(value) => {
              const picked = POD_SIZE_KEYS.find((key) => key === value)
              if (picked) {
                set(POD_SIZE_PRESETS[picked])
              }
            }}
          >
            {POD_SIZE_KEYS.map((key) => (
              <ToggleGroupItem key={key} value={key}>
                {podSizeLabel(t, key)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="grid grid-cols-3 gap-3">
            {field('cpu', t('fleet.join.pool.cpuPerPod', 'CPU'))}
            {field('memoryGib', t('fleet.join.pool.memory', 'RAM (GiB)'))}
            {field('diskGib', t('fleet.join.ondemand.disk', 'Disk (GiB)'))}
          </div>
          <span className="text-xs text-muted-foreground">
            {recommended(
              t('fleet.join.pool.mediumDiskSize', 'Medium (2 CPU, 4 GiB RAM, 10 GiB disk)')
            )}
          </span>
        </div>
        <FleetWorkerLimitField
          limited={limited}
          onLimitedChange={(next) => {
            setLimited(next)
            set({ agentsPerPod: next ? String(podSlots(formPodSize(form), null)) : '' })
          }}
          value={form.agentsPerPod}
          onChange={(agentsPerPod) => set({ agentsPerPod })}
          invalid={limitMissing || (!read.ok && read.field === 'memberMaxWorkers')}
          numberLabel={t('fleet.join.pool.agentsPerPod', 'Agents per pod')}
          hint={
            onDemand
              ? t(
                  'fleet.join.pool.limitOnDemandHint',
                  'Off: no limit. A pod takes agents while its own CPU and RAM requests have room; pods are planned at one agent per 1 CPU and 2 GiB. 1: a pod per agent.'
                )
              : t(
                  'fleet.join.pool.limitHint',
                  'Off: no limit. A pod takes agents while its free RAM, CPU and disk cover them.'
                )
          }
        />
        {onDemand ? <OnDemandHeavyPodFields field={field} /> : null}
        {field(
          'image',
          t('fleet.join.pool.image', 'Image'),
          workerImage
            ? recommended(t('fleet.join.pool.workerImage', 'this coordinator’s worker image'))
            : t(
                'fleet.join.pool.noWorkerImage',
                'No worker image known here. Set one with `orca orchestration worker-image-set --image <repository@sha256:...>`, or enter repository@sha256:… (a digest, not a tag).'
              )
        )}
        {mismatch ? (
          <p className="text-xs text-status-warning-text">
            {t(
              'fleet.join.pool.versionMismatch',
              'This image has Orca {{image}}; this coordinator runs {{coordinator}}. Workers may miss newer features.',
              mismatch
            )}
          </p>
        ) : null}
        {field(
          'namespace',
          t('fleet.join.pool.namespace', 'Namespace'),
          recommended(t('fleet.join.pool.namespaceDefault', 'the pool name')),
          form.name.trim() || undefined
        )}
        <Collapsible>
          <CollapsibleTrigger variant="row" className="justify-start">
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
            />
            {t('fleet.join.pool.advanced', 'Advanced')}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="grid gap-3 pt-1">
              {onDemand ? <OnDemandAdvancedFields field={field} /> : null}
              <div className="grid gap-1 text-sm">
                <span>{t('fleet.join.dialog.signIn', 'How agents sign in')}</span>
                <Select
                  value={form.trust}
                  onValueChange={(value) =>
                    set({
                      trust: FLEET_TRUST_CHOICES.find((tier) => tier === value) ?? 'restricted'
                    })
                  }
                >
                  <SelectTrigger aria-label={t('fleet.join.dialog.signIn', 'How agents sign in')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FLEET_TRUST_CHOICES.map((tier) => (
                      <SelectItem key={tier} value={tier}>
                        {trustTierLabel(t, tier)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-xs text-muted-foreground">
                  {recommended(trustTierLabel(t, 'restricted'))}
                </span>
              </div>
              {field(
                'labels',
                t('fleet.join.pool.labels', 'Labels'),
                t('fleet.join.pool.labelsHint', 'key=value, separated by commas.')
              )}
              <JoinablePoolStorageFields
                form={form}
                set={set}
                field={field}
                recommended={recommended}
              />
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </FleetDialogFrame>
  )
}

function editDescription(
  t: ReturnType<typeof useTranslate>,
  impact: { live: boolean; helm: boolean } | null
): string {
  if (impact?.helm) {
    return t(
      'fleet.join.pool.editNeedsHelm',
      'Image, storage and other chart values need a helm upgrade: after saving, the card offers Copy upgrade command. Pods, sizes, limits and trust apply now.'
    )
  }
  return t(
    'fleet.join.pool.editAppliesNow',
    'Applies now: the manager picks these up within seconds, no helm needed. Image and storage changes need a helm upgrade.'
  )
}

function poolKindHint(t: ReturnType<typeof useTranslate>, onDemand: boolean): string {
  return onDemand
    ? t(
        'fleet.join.pool.modeOnDemandHint',
        'Pods made per agent as work needs them; each goes when its work ends.'
      )
    : t(
        'fleet.join.pool.modeFixedHint',
        'A StatefulSet keeps the set number of long-lived pods running, each with its own volume.'
      )
}

function podSizeLabel(t: ReturnType<typeof useTranslate>, key: PodSizePreset): string {
  if (key === 'small') {
    return t('fleet.join.pool.sizeSmall', 'Small')
  }
  return key === 'medium'
    ? t('fleet.join.pool.sizeMedium', 'Medium')
    : t('fleet.join.pool.sizeLarge', 'Large')
}

/** The schema's field a form field feeds, for marking it invalid. */
function fieldOfSchema(key: TextField): string {
  if (key === 'cpu' || key === 'memoryGib') {
    return 'size'
  }
  if (key === 'agentsPerPod') {
    return 'memberMaxWorkers'
  }
  if (key === 'maxCpu' || key === 'maxMemoryGib' || key === 'maxDiskGib') {
    return 'maxSize'
  }
  if (key === 'heavyCpu' || key === 'heavyMemoryGib' || key === 'heavyDiskGib') {
    return 'heavySize'
  }
  if (key === 'totalMemoryGib') {
    return 'totalMemoryMib'
  }
  if (key === 'diskGib') {
    return 'size'
  }
  return key === 'maxMembers' ? 'maxMembers' : key
}
