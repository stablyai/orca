import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, View } from 'react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { MobileNativeChatSheetLinks } from '../message-actions/MobileNativeChatSheetLinks'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { Check, Copy } from 'lucide-react-native'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../../../components/sheets/SheetSecondaryButton'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { triggerError, triggerSuccess } from '../../../../platform/haptics/haptics'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { mobileNativeChatStepExitCode } from './mobile-native-chat-step-words'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'

/** Long enough to read "Copied", short enough that a second copy finds the button ready. */
const COPIED_MS = 1600

/** One step's sheet: what it was for, how it ended, and its command and output to read or copy. */
export function MobileNativeChatToolLineSheet({
  visible,
  onClose,
  onAfterClose,
  title,
  status,
  duration,
  exitCode,
  command,
  output,
  outputLoading = false,
  openFile,
  copyOutputLabel,
  subtitle: subtitleOverride,
  children
}: {
  visible: boolean
  onClose: () => void
  onAfterClose?: () => void
  title: string
  /** How the step stands; null when the phone can't tell. */
  status: 'running' | 'done' | 'failed' | 'stopped' | null
  duration: string | null
  exitCode: number | undefined
  command: string | null
  output: string | null
  /** Copy waits while the whole output is still being read. */
  outputLoading?: boolean
  openFile?: () => void
  /** "Copy output" by default; a subagent's sheet copies its answer, an edit's its diff. */
  copyOutputLabel?: string
  /** In place of the status line: an edit says its folder and counts. */
  subtitle?: string
  /** The step's command, output, diff or search results. */
  children: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const failingExitCode = mobileNativeChatStepExitCode(exitCode)
  // Only a failing exit code is news; a clean one is the norm.
  const subtitle =
    subtitleOverride ??
    [
      status === 'failed'
        ? t('chat.toolSheet.failed', 'Failed')
        : status === 'running'
          ? t('chat.eventRow.running', 'Running')
          : status === 'stopped'
            ? t('chat.toolSheet.stopped', 'Stopped')
            : status === 'done'
              ? t('chat.toolSheet.done', 'Done')
              : null,
      failingExitCode !== undefined
        ? t('chat.toolSheet.exitCode', 'exit {{value0}}', { value0: failingExitCode })
        : null,
      duration
    ]
      .filter(Boolean)
      .join(' · ')
  const colors = useMobileColors()
  // A file step's sheet only opens the file; an edit's copies its diff beside that.
  const copies = !openFile || copyOutputLabel !== undefined
  // Which copy just landed: its button says "Copied" with a green check for a moment, with a tap.
  const [copied, setCopied] = useState<'command' | 'output' | null>(null)
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!visible) {
      setCopied(null)
    }
    return () => {
      if (settle.current !== null) {
        clearTimeout(settle.current)
      }
    }
  }, [visible])
  const copy = (what: 'command' | 'output', value: string) => {
    void clipboard.writeText(value).then(
      () => {
        triggerSuccess()
        setCopied(what)
        if (settle.current !== null) {
          clearTimeout(settle.current)
        }
        settle.current = setTimeout(() => setCopied(null), COPIED_MS)
      },
      (error: unknown) => {
        triggerError()
        Alert.alert(t('chat.toolSheet.copyFailed', 'Copy failed'), errorMessage(error))
      }
    )
  }
  return (
    <MobileNativeChatSheetLinks onClose={onClose}>
      <BottomDrawer visible={visible} onClose={onClose} onAfterClose={onAfterClose}>
        <SheetHeader title={title} subtitle={subtitle} onClose={onClose} />
        {children}
        {(copies && (command || output)) || openFile ? (
          <View style={styles.actions}>
            {copies && command ? (
              <View style={styles.action}>
                <SheetSecondaryButton
                  icon={copied === 'command' ? Check : Copy}
                  iconColor={copied === 'command' ? colors.statusGreen : undefined}
                  label={
                    copied === 'command'
                      ? t('common.copied', 'Copied')
                      : t('chat.toolSheet.copyCommand', 'Copy command')
                  }
                  onPress={() => copy('command', command)}
                />
              </View>
            ) : null}
            {copies && output ? (
              <View style={styles.action}>
                <SheetSecondaryButton
                  icon={copied === 'output' ? Check : Copy}
                  iconColor={copied === 'output' ? colors.statusGreen : undefined}
                  label={
                    copied === 'output'
                      ? t('common.copied', 'Copied')
                      : (copyOutputLabel ?? t('chat.toolSheet.copyOutput', 'Copy output'))
                  }
                  busy={outputLoading}
                  onPress={() => copy('output', output)}
                />
              </View>
            ) : null}
            {/* Opening the file is the sheet's one primary action, after its copies. */}
            {openFile ? (
              <View style={styles.action}>
                <SheetPrimaryButton
                  label={t('chat.toolSheet.openFile', 'Open file')}
                  onPress={() => {
                    onClose()
                    openFile()
                  }}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </BottomDrawer>
    </MobileNativeChatSheetLinks>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // On the drawer's own 16 inset, as the detail above them.
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg
  },
  action: { flex: 1 }
}))
