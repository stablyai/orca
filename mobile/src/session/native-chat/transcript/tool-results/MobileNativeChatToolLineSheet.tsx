import type { ReactNode } from 'react'
import { Alert, View } from 'react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { Copy } from 'lucide-react-native'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../../../components/sheets/SheetSecondaryButton'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { triggerError } from '../../../../platform/haptics/haptics'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

/** One step's sheet: what it was for, how it ended, and its command and output to read or copy. */
export function MobileNativeChatToolLineSheet({
  visible,
  onClose,
  title,
  failed,
  duration,
  exitCode,
  command,
  output,
  openFile,
  copyOutputLabel,
  children
}: {
  visible: boolean
  onClose: () => void
  title: string
  failed: boolean
  duration: string | null
  exitCode: number | undefined
  command: string | null
  output: string | null
  openFile?: () => void
  /** "Copy output" by default; a subagent's sheet copies its answer. */
  copyOutputLabel?: string
  /** The step's command, output, diff or search results. */
  children: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  // Only a failing exit code is news; a clean one is the norm.
  const subtitle = [
    failed ? t('chat.toolSheet.failed', 'Failed') : t('chat.toolSheet.done', 'Done'),
    exitCode !== undefined && Number.isSafeInteger(exitCode) && exitCode !== 0
      ? t('chat.toolSheet.exitCode', 'exit {{value0}}', { value0: exitCode })
      : null,
    duration
  ]
    .filter(Boolean)
    .join(' · ')
  const copy = (value: string) => {
    void clipboard.writeText(value).catch((error: unknown) => {
      triggerError()
      Alert.alert(
        t('chat.toolSheet.copyFailed', 'Copy failed'),
        error instanceof Error ? error.message : String(error)
      )
    })
  }
  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      <SheetHeader title={title} subtitle={subtitle} onClose={onClose} />
      {children}
      {openFile ? (
        <View style={styles.actions}>
          <View style={styles.action}>
            <SheetPrimaryButton
              label={t('chat.toolSheet.openFile', 'Open file')}
              onPress={() => {
                onClose()
                openFile()
              }}
            />
          </View>
        </View>
      ) : command || output ? (
        <View style={styles.actions}>
          {command ? (
            <View style={styles.action}>
              <SheetSecondaryButton
                icon={Copy}
                label={t('chat.toolSheet.copyCommand', 'Copy command')}
                onPress={() => copy(command)}
              />
            </View>
          ) : null}
          {output ? (
            <View style={styles.action}>
              <SheetSecondaryButton
                icon={Copy}
                label={copyOutputLabel ?? t('chat.toolSheet.copyOutput', 'Copy output')}
                onPress={() => copy(output)}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg
  },
  action: { flex: 1 }
}))
