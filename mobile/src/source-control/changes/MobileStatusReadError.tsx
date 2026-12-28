import { useEffect } from 'react'
import { AccessibilityInfo, ScrollView, Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { FOLDER_PROJECT_STATUS_READ_ERROR } from '../../../../src/shared/git/status/folder-project-status-read-error'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { hostOs } from '../../platform/host-os'
import { useThemedStyles } from '../../theme/themed-styles'
import type { MobileGitStatusHostPayload } from '../git/git-status-reply-schema'
import { stylesSheet } from '../mobile-source-control-styles'

/** The host's status failure worth showing; a folder project, with nothing ever read, is not one. */
export function mobileStatusReadError(
  status: MobileGitStatusHostPayload | null
): string | undefined {
  const folderProject =
    status?.readError === FOLDER_PROJECT_STATUS_READ_ERROR && !status.branch && !status.head
  return folderProject ? undefined : status?.readError
}

// Git's own words, scrolled rather than cut: the useful part is often the last line.
function GitMessage({ text, centered }: { text: string; centered?: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <ScrollView style={styles.feedbackScroll} nestedScrollEnabled>
      <Text
        style={[styles.feedbackText, styles.feedbackError, centered && { textAlign: 'center' }]}
        selectable
      >
        {text}
      </Text>
    </ScrollView>
  )
}

/** Above listed files, read aloud as it appears. */
export function MobileStatusReadErrorNote({
  error,
  status,
  visible = true
}: {
  error: string
  status: MobileGitStatusHostPayload | null
  /** False on a tab that is mounted but hidden, which stays silent until it is shown. */
  visible?: boolean
}) {
  const t = useMobileTranslation()
  // With no read that worked, the files listed are committed ones and none of them is out of date.
  const warning =
    status?.branch || status?.head
      ? t(
          'sourceControl.content.statusReadFailedStale',
          'Git could not read this workspace. Changes shown may be out of date.'
        )
      : t('sourceControl.content.statusReadFailed', 'Git could not read this workspace')
  const text = `${warning}\n${error}`
  useEffect(() => {
    // Android reads the live region; iOS has none.
    if (visible && hostOs() === 'ios') {
      AccessibilityInfo.announceForAccessibility(text)
    }
  }, [text, visible])
  return (
    <View accessibilityLiveRegion="polite">
      <GitMessage text={text} />
    </View>
  )
}

/** In place of an empty list, which would read as a clean tree. */
export function MobileStatusReadErrorState({
  error,
  onRetry,
  bottomInset
}: {
  error: string
  onRetry: (() => void) | undefined
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={CircleAlert}
      title={t('sourceControl.content.statusReadFailed', 'Git could not read this workspace')}
      action={onRetry ? { label: t('common.retry', 'Retry'), onPress: onRetry } : null}
      bottomInset={bottomInset}
    >
      <GitMessage text={error} centered />
    </MobileStateView>
  )
}
