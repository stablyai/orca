import { Text, View } from 'react-native'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { desktopWslHostGaps, type DesktopWslHostGap } from './server-host-health'

/** One line per WSL host whose projects this phone can't list now; null when every host lists. */
export function desktopWslHostNotice(
  hosts: readonly MobileRelayHost[],
  computerName: string,
  t: Translate
): string | null {
  const gaps = desktopWslHostGaps(hosts)
  if (gaps.length === 0) {
    return null
  }
  const computer =
    computerName.trim() || t('worktree.desktopWslHostNotice.yourComputer', 'your computer')
  return gaps.map((gap) => gapLine(gap, computer, t)).join('\n')
}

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

/** The notice above a list that still has rows of its own. */
export function DesktopWslHostNoticeLine({ notice }: { notice: string }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.container} accessibilityRole="text">
      <Text style={styles.text}>{notice}</Text>
    </View>
  )
}

/** The notice for the current host list, translated. */
export function useDesktopWslHostNotice(
  hosts: readonly MobileRelayHost[],
  computerName: string
): string | null {
  const t = useMobileTranslation()
  return desktopWslHostNotice(hosts, computerName, t)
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
