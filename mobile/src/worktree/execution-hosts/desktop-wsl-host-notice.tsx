import { Text, View } from 'react-native'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { DesktopWslHostGap } from './server-host-health'

// Why: a phone never starts or connects the desktop's WSL host, so each line says where to.
function gapLine(gap: DesktopWslHostGap, computer: string, t: Translate): string {
  // An older desktop sends no distro, and its label already says the host is WSL.
  const host = gap.distro
    ? t('worktree.desktopWslHostNotice.distroHost', 'WSL distro {{distro}}', { distro: gap.distro })
    : gap.label
  const options = { host, computer }
  if (gap.reason === 'stopped') {
    return t(
      'worktree.desktopWslHostNotice.stopped',
      'Projects on {{host}} aren’t available: the distro is stopped. Open Orca on {{computer}} to start it.',
      options
    )
  }
  if (gap.reason === 'update-needed') {
    return t(
      'worktree.desktopWslHostNotice.updateNeeded',
      'Projects on {{host}} aren’t available: its Orca server needs an update. Open Orca on {{computer}} to update it.',
      options
    )
  }
  return t(
    'worktree.desktopWslHostNotice.notConnected',
    'Projects on {{host}} aren’t available: {{computer}} isn’t connected to it. Open Orca on {{computer}} to connect it.',
    options
  )
}

/** One line per WSL host whose projects this phone can't list now. */
export function DesktopWslHostNoticeLine({
  gaps,
  computerName
}: {
  gaps: readonly DesktopWslHostGap[]
  computerName: string
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const computer =
    computerName.trim() || t('worktree.desktopWslHostNotice.yourComputer', 'your computer')
  return (
    <View style={styles.container} accessibilityRole="text">
      <Text style={styles.text}>{gaps.map((gap) => gapLine(gap, computer, t)).join('\n')}</Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  text: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  }
}))
