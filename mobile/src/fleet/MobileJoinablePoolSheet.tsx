import { useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { TextField } from '../components/composer-input/TextField'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { MobilePoolKindPicker, MobileVolumeOnRetirePicker } from './MobilePoolKindFields'
import { SettingsNote } from '../settings/settings-screen-frame'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { spacing, typography } from '../theme/mobile-theme'
import type {
  JoinablePool,
  JoinablePoolInput,
  WorkerImage
} from '../../../src/shared/orchestration/worker-join/worker-join-contract'
import {
  joinablePoolEditImpact,
  joinablePoolFormDefaults,
  joinablePoolFormOf,
  readJoinablePoolForm,
  recommendedStorageGib,
  workerImageVersionMismatch,
  type JoinablePoolForm
} from '../../../src/shared/orchestration/fleet-dashboard/joinable-pool-form'

type TextKey = Exclude<
  keyof JoinablePoolForm,
  'trust' | 'persistentStorage' | 'mode' | 'volumeOnRetire'
>
type Field = { key: TextKey; label: string; numeric: boolean; hint?: string; placeholder?: string }

/** Create (or, with `pool`, edit) a joinable pool on the phone, with Worker system login. */
export function MobileJoinablePoolSheet({
  visible,
  pool,
  onClose,
  onCreate,
  image
}: {
  visible: boolean
  pool?: JoinablePool
  onClose: () => void
  onCreate: (pool: JoinablePoolInput) => Promise<boolean>
  image: { workerImage: WorkerImage | null; coordinatorVersion: string | null }
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const workerImage = image.workerImage
  const [typed, setForm] = useState<JoinablePoolForm>(() =>
    pool ? joinablePoolFormOf(pool) : joinablePoolFormDefaults(null)
  )
  // null: the worker image, which may arrive after the sheet opened; a typed one overrides it.
  const [imageEdit, setImageEdit] = useState<string | null>(pool ? pool.image : null)
  const form = { ...typed, image: imageEdit ?? workerImage?.image ?? '' }
  const [busy, setBusy] = useState(false)
  const read = readJoinablePoolForm(form)
  const onDemand = form.mode === 'on-demand'
  const impact = pool && read.ok ? joinablePoolEditImpact(pool, read.pool) : null
  const mismatch = workerImageVersionMismatch(form.image, workerImage, image.coordinatorVersion)
  const recommended = (value: string) =>
    t('fleet.join.pool.recommended', 'Recommended: {{value}}', { value })
  const none = t('fleet.join.ondemand.none', 'none')
  const podCount: Field[] = onDemand
    ? [
        {
          key: 'minIdle',
          label: t('fleet.join.ondemand.minIdle', 'Min free agent slots'),
          numeric: true,
          hint: `${t('fleet.join.ondemand.minIdleHint', 'Free agent slots kept ready, on running pods first and else on warm pods, so a start takes seconds. 0: a pod per start only.')} ${recommended('1')}`
        },
        {
          key: 'maxPods',
          label: t('fleet.join.ondemand.maxPods', 'Max pods'),
          numeric: true,
          hint: `${t('fleet.join.ondemand.maxPodsHint', 'Busy and idle together; more starts wait in a queue.')} ${recommended('5')}`
        }
      ]
    : [
        {
          key: 'maxMembers',
          label: t('fleet.join.pool.pods', 'Pods'),
          numeric: true,
          hint: `${t('fleet.join.pool.podsHint', 'How many pods the chart runs. Each pod joins as one worker host.')} ${recommended('3')}`
        }
      ]
  const onDemandAdvanced: Field[] = onDemand
    ? [
        {
          key: 'maxCpu',
          label: t('fleet.join.ondemand.maxCpu', 'Largest pod: CPU'),
          numeric: true,
          placeholder: none
        },
        {
          key: 'maxMemoryGib',
          label: t('fleet.join.ondemand.maxMemory', 'Largest pod: RAM (GiB)'),
          numeric: true,
          placeholder: none
        },
        {
          key: 'maxDiskGib',
          label: t('fleet.join.ondemand.maxDisk', 'Largest pod: disk (GiB)'),
          numeric: true,
          placeholder: none,
          hint: t(
            'fleet.join.ondemand.maxSizeHint',
            'A start asks with --cpu/--ram/--disk, else what that kind of work used lately, else the default size; never more than this.'
          )
        },
        {
          key: 'totalCpu',
          label: t('fleet.join.ondemand.totalCpu', 'Total CPU (all pods)'),
          numeric: true,
          placeholder: none
        },
        {
          key: 'totalMemoryGib',
          label: t('fleet.join.ondemand.totalMemory', 'Total RAM (GiB)'),
          numeric: true,
          placeholder: none
        },
        {
          key: 'idleTimeoutMinutes',
          label: t('fleet.join.ondemand.idleTimeout', 'Idle timeout (minutes)'),
          numeric: true,
          hint: t(
            'fleet.join.ondemand.idleTimeoutHint',
            'A worker kept open with nothing running loses its pod after this long; reopening it starts a new one (its volume comes back with persistent storage). 0: never. Recommended: 30'
          )
        }
      ]
    : []
  const off = t('fleet.join.ondemand.heavyOff', 'off')
  const heavy: Field[] = onDemand
    ? [
        {
          key: 'heavyCpu',
          label: t('fleet.join.ondemand.heavyCpu', 'Heavy pod: CPU (optional)'),
          numeric: true,
          placeholder: off
        },
        {
          key: 'heavyMemoryGib',
          label: t('fleet.join.ondemand.heavyMemory', 'Heavy pod: RAM (GiB)'),
          numeric: true,
          placeholder: off
        },
        {
          key: 'heavyDiskGib',
          label: t('fleet.join.ondemand.heavyDisk', 'Heavy pod: disk (GiB)'),
          numeric: true,
          placeholder: off,
          hint: t(
            'fleet.join.ondemand.heavySizeHint',
            'Heavy work (heavy builds and agents) gets its own pod of at least this size, never a default or warm one; it counts against max pods and the totals. Empty: heavy work is sized like any other.'
          )
        }
      ]
    : []
  const main: Field[] = [
    ...(pool
      ? []
      : [{ key: 'name' as const, label: t('fleet.join.pool.name', 'Name'), numeric: false }]),
    ...podCount,
    {
      key: 'cpu',
      label: t('fleet.join.pool.cpuPerPod', 'CPU'),
      numeric: true,
      hint: recommended(
        t('fleet.join.pool.mediumDiskSize', 'Medium (2 CPU, 4 GiB RAM, 10 GiB disk)')
      )
    },
    { key: 'memoryGib', label: t('fleet.join.pool.memory', 'RAM (GiB)'), numeric: true },
    { key: 'diskGib', label: t('fleet.join.ondemand.disk', 'Disk (GiB)'), numeric: true },
    ...heavy,
    {
      key: 'image',
      label: t('fleet.join.pool.image', 'Image'),
      numeric: false,
      hint: workerImage
        ? recommended(t('fleet.join.pool.workerImage', 'this coordinator’s worker image'))
        : t(
            'fleet.join.pool.noWorkerImage',
            'No worker image known here. Set one with `orca orchestration worker-image-set --image <repository@sha256:...>`, or enter repository@sha256:… (a digest, not a tag).'
          )
    },
    ...(pool
      ? []
      : [
          {
            key: 'namespace' as const,
            label: t('fleet.join.pool.namespace', 'Namespace'),
            numeric: false,
            hint: recommended(t('fleet.join.pool.namespaceDefault', 'the pool name')),
            placeholder: form.name.trim() || undefined
          }
        ]),
    ...onDemandAdvanced,
    {
      key: 'agentsPerPod',
      label: t('fleet.join.pool.agentsPerPod', 'Agents per pod'),
      numeric: false,
      hint: onDemand
        ? t(
            'fleet.join.pool.agentsPerPodOnDemandHint',
            'Agents one pod runs at once; a pod is added only when every pod is full. Auto: one per 1 CPU and 2 GiB of the pod size. 1: a pod per agent.'
          )
        : t(
            'fleet.join.pool.agentsPerPodHint',
            'Auto starts agents on a pod while its free RAM, CPU and disk cover them. A number is an upper limit.'
          ),
      placeholder: t('fleet.join.pool.auto', 'Auto')
    },
    {
      key: 'labels',
      label: t('fleet.join.pool.labels', 'Labels'),
      numeric: false,
      hint: t('fleet.join.pool.labelsHint', 'key=value, separated by commas.')
    }
  ]
  const storage: Field[] = form.persistentStorage
    ? [
        {
          key: 'storageGib',
          label: t('fleet.join.pool.storageSize', 'Size (GiB)'),
          numeric: true,
          hint: recommended(String(recommendedStorageGib(form)))
        },
        {
          key: 'storageClass',
          label: t('fleet.join.pool.diskClass', 'Disk class (optional)'),
          numeric: false,
          hint: t('fleet.join.pool.diskClassHint', 'Empty: the cluster default.')
        }
      ]
    : []
  const renderField = (field: Field) => (
    <View key={field.key}>
      <TextField
        label={field.label}
        value={form[field.key]}
        placeholder={field.placeholder}
        onChangeText={(value) =>
          field.key === 'image'
            ? setImageEdit(value)
            : setForm((prev) => ({ ...prev, [field.key]: value }))
        }
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={field.numeric ? 'decimal-pad' : 'default'}
      />
      {field.hint ? <SettingsNote>{field.hint}</SettingsNote> : null}
    </View>
  )
  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      <SheetHeader
        title={
          pool
            ? t('fleet.join.pool.editTitle', 'Edit pool {{name}}', { name: pool.name })
            : t('fleet.join.pool.title', 'Create joinable pool')
        }
        leading={{ label: t('common.cancel', 'Cancel'), onPress: onClose }}
        trailing={{
          label: pool
            ? t('fleet.join.pool.save', 'Save')
            : t('fleet.join.pool.confirm', 'Create pool'),
          disabled: !read.ok,
          busy,
          onPress: () => {
            if (!read.ok) {
              return
            }
            setBusy(true)
            void onCreate(read.pool).then((created) => {
              setBusy(false)
              if (created) {
                if (!pool) {
                  setForm(joinablePoolFormDefaults(null))
                  setImageEdit(null)
                }
                onClose()
              }
            })
          }
        }}
      />
      <ScrollView keyboardShouldPersistTaps="handled">
        <MobilePoolKindPicker
          mode={form.mode}
          locked={!!pool}
          onChange={(mode) => setForm((prev) => ({ ...prev, mode }))}
        />
        {pool ? (
          <SettingsNote>
            {impact?.helm
              ? t(
                  'fleet.join.pool.editNeedsHelm',
                  'Image, storage and other chart values need a helm upgrade: after saving, the card offers Copy upgrade command. Pods, sizes, limits and trust apply now.'
                )
              : t(
                  'fleet.join.pool.editAppliesNow',
                  'Applies now: the manager picks these up within seconds, no helm needed. Image and storage changes need a helm upgrade.'
                )}
          </SettingsNote>
        ) : null}
        {main.map(renderField)}
        {mismatch ? (
          <SettingsNote>
            {t(
              'fleet.join.pool.versionMismatch',
              'This image has Orca {{image}}; this coordinator runs {{coordinator}}. Workers may miss newer features.',
              mismatch
            )}
          </SettingsNote>
        ) : null}
        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>
            {t('fleet.join.pool.persistent', 'Persistent storage per pod')}
          </Text>
          <MobileSwitch
            accessibilityLabel={t('fleet.join.pool.persistent', 'Persistent storage per pod')}
            value={form.persistentStorage}
            onValueChange={(persistentStorage) =>
              setForm((prev) => ({ ...prev, persistentStorage }))
            }
          />
        </View>
        <SettingsNote>
          {t(
            'fleet.join.pool.persistentHint',
            'Keeps each pod’s workspaces and agent state on its own volume, so a restarted pod resumes its work in place. Off: pods use temporary disk; a restarted pod starts empty and its work moves to another host.'
          )}
        </SettingsNote>
        {form.persistentStorage ? (
          <MobileVolumeOnRetirePicker
            onDemand={onDemand}
            value={form.volumeOnRetire}
            onChange={(volumeOnRetire) => setForm((prev) => ({ ...prev, volumeOnRetire }))}
          />
        ) : null}
        {storage.map(renderField)}
        <SettingsNote>
          {t(
            'fleet.join.pool.mobileSignInHint',
            'Pods start with Worker system login: agents use the login signed in on each pod. Once created, open the pool and copy its install command.'
          )}
        </SettingsNote>
      </ScrollView>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  switchRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: spacing.md,
    padding: spacing.lg
  },
  switchLabel: { flex: 1, color: colors.textPrimary, fontSize: typography.bodySize }
}))
