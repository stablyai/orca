import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import type { FleetHost } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { SpaceReclaimDisk } from '../../../src/shared/workspace-disk-space/space-reclaim-types'
import { isLowDisk } from '../../../src/shared/workspace-disk-space/space-reclaim-classify'

export function fleetHostLowDisk(host: FleetHost): boolean {
  const res = host.facts?.resources ?? null
  return res !== null && isLowDisk(res.diskFreeMib, res.diskTotalMib)
}

/** "Low disk" on a host row; a tap opens Free up space on that host. */
export function MobileLowDiskChip({
  hostName,
  onPress
}: {
  hostName: string
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      style={({ pressed }) => [styles.chip, pressed && pressedStyle]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t('fleet.host.lowDiskOpen', 'Low disk on {{host}}: open Space', {
        host: hostName
      })}
      hitSlop={8}
    >
      <Text style={styles.chipText}>{t('fleet.host.lowDisk', 'Low disk')}</Text>
    </Pressable>
  )
}

/** The volume's used share as a bar, with free and total under it. */
export function MobileReclaimDiskBar({ disk }: { disk: SpaceReclaimDisk }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const used = disk.totalBytes > 0 ? 1 - disk.freeBytes / disk.totalBytes : 0
  const low = isLowDisk(disk.freeBytes / (1024 * 1024), disk.totalBytes / (1024 * 1024))
  const free = formatBytes(disk.freeBytes)
  const line =
    disk.totalBytes > 0
      ? t('workspaceSpace.reclaim.diskFree', '{{free}} free of {{total}}', {
          free,
          total: formatBytes(disk.totalBytes)
        })
      : t('workspaceSpace.reclaim.diskFreeOnly', '{{free}} free', { free })
  return (
    <View style={styles.disk} accessible accessibilityLabel={line}>
      <View style={styles.track}>
        <View
          style={[
            styles.fill,
            {
              width: `${Math.round(Math.min(1, Math.max(0, used)) * 100)}%`,
              backgroundColor: low ? colors.statusRed : colors.accentBlue
            }
          ]}
        />
      </View>
      <Text style={[styles.diskText, low && { color: colors.statusRed }]}>{line}</Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  chip: {
    paddingHorizontal: spacing.xsm,
    paddingVertical: 2,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.statusRed
  },
  chipText: { color: colors.statusRed, fontSize: 11, fontWeight: '600' },
  disk: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.xs },
  track: {
    height: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: { height: 8, borderRadius: radii.pill },
  diskText: { color: colors.textSecondary, fontSize: 13 }
}))
