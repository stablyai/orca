import { Text, View } from 'react-native'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { SettingsNote } from '../settings/settings-screen-frame'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { spacing, type } from '../theme/mobile-theme'
import type {
  JoinablePoolMode,
  PoolVolumeOnRetire
} from '../../../src/shared/orchestration/worker-join/pool-on-demand-settings'

/** Fixed pods or on demand, with what the choice does; a pool keeps its kind once made. */
export function MobilePoolKindPicker({
  mode,
  locked,
  onChange
}: {
  mode: JoinablePoolMode
  locked: boolean
  onChange: (mode: JoinablePoolMode) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <View style={styles.segmentRow}>
        <MobileSegmentedControl<JoinablePoolMode>
          segments={[
            {
              value: 'on-demand',
              label: t('fleet.join.pool.modeOnDemandShort', 'On demand')
            },
            {
              value: 'fixed',
              label: t('fleet.join.pool.modeFixedShort', 'Fixed pods')
            }
          ]}
          selected={mode}
          onSelect={onChange}
          disabled={locked}
          fill
          onSheet
        />
      </View>
      <SettingsNote>
        {mode === 'on-demand'
          ? t(
              'fleet.join.pool.modeOnDemandHint',
              'Pods made per agent as work needs them; each goes when its work ends.'
            )
          : t(
              'fleet.join.pool.modeFixedHint',
              'A StatefulSet keeps the set number of long-lived pods running, each with its own volume.'
            )}
      </SettingsNote>
    </>
  )
}

/** On demand: Reuse or Delete a retired pod's volume. Fixed: volumes are always kept. */
export function MobileVolumeOnRetirePicker({
  onDemand,
  value,
  onChange
}: {
  onDemand: boolean
  value: PoolVolumeOnRetire
  onChange: (value: PoolVolumeOnRetire) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  if (!onDemand) {
    return (
      <SettingsNote>
        {t(
          'fleet.join.pool.volumeFixedKept',
          'Fixed pods keep their volumes when they go (StatefulSet retention: Retain).'
        )}
      </SettingsNote>
    )
  }
  return (
    <>
      <Text style={styles.label}>
        {t('fleet.join.pool.volumeOnRetire', 'Volume when a pod goes')}
      </Text>
      <View style={styles.segmentRow}>
        <MobileSegmentedControl<PoolVolumeOnRetire>
          segments={[
            { value: 'reuse', label: t('fleet.join.pool.volumeReuse', 'Reuse') },
            { value: 'delete', label: t('fleet.join.pool.volumeDelete', 'Delete') }
          ]}
          selected={value}
          onSelect={onChange}
          fill
          onSheet
        />
      </View>
      <SettingsNote>
        {`${t(
          'fleet.join.pool.volumeOnRetireHint',
          'Reuse keeps clones for the next pod; Delete frees the disk when a pod goes.'
        )} ${t('fleet.join.pool.recommended', 'Recommended: {{value}}', {
          value: t('fleet.join.pool.volumeReuse', 'Reuse')
        })}`}
      </SettingsNote>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  segmentRow: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  label: {
    color: colors.textPrimary,
    ...type.rowTitle,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md
  }
}))
