import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { StyleSheet, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { ArrivalFade } from '../../../components/motion/ArrivalFade'
import { MOTION_ROLES } from '../../../components/motion/motion-roles'
import { useShownAfter } from '../../../components/motion/use-shown-after'
import { MobileStateView } from '../../../components/feedback/MobileStateView'
import { NavBarRefreshLine } from '../../../components/nav-bar/NavBar'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import type { TerminalResumeState } from '../streaming/terminal-stream-resume'

// The same wait the tab list gives before it offers Retry.
const LATE_MS = 12_000
// A stopped stream is opened again on its own a few times within a second or two.
const RETRIES_OVER_MS = 2_000

/** Over a terminal with nothing to show yet: the refresh line once it is slow, then what is wrong and Retry. */
export function TerminalFirstOutput({
  handle,
  terminalResume,
  shown,
  onRetry
}: {
  handle: string
  terminalResume: TerminalResumeState
  /** This pane is on screen and its computer is connected. */
  shown: boolean
  onRetry: (handle: string) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const wait = useSyncExternalStore(
    terminalResume.subscribe,
    useCallback(() => terminalResume.firstOutputWait(handle), [terminalResume, handle])
  )
  return shown && wait !== null ? (
    <FirstOutputWaitView
      key={attempt}
      stopped={wait === 'stopped'}
      onRetry={() => {
        setAttempt(attempt + 1)
        onRetry(handle)
      }}
    />
  ) : null
}

function FirstOutputWaitView({ stopped, onRetry }: { stopped: boolean; onRetry: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const slow = useShownAfter(true, MOTION_ROLES.contentSwap.spinnerDelayMs)
  const [overdue, setOverdue] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setOverdue(true), LATE_MS)
    return () => clearTimeout(timer)
  }, [])
  // Kept once said, so a later try in the background doesn't take the message away and back.
  useEffect(() => {
    if (!stopped) {
      return undefined
    }
    const timer = setTimeout(() => setOverdue(true), RETRIES_OVER_MS)
    return () => clearTimeout(timer)
  }, [stopped])
  if (!overdue) {
    return slow ? (
      <View pointerEvents="none" style={styles.line}>
        <NavBarRefreshLine />
      </View>
    ) : null
  }
  return (
    <View style={styles.message}>
      <ArrivalFade animate>
        <MobileStateView
          icon={CircleAlert}
          title={t(
            'session.activeContent.terminalTakingLonger',
            'Terminal is taking longer than expected'
          )}
          action={{ label: t('common.retry', 'Retry'), onPress: onRetry }}
        />
      </ArrivalFade>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: { position: 'absolute', top: 0, left: 0, right: 0, height: 2 },
  // The app's ground, not the terminal's: a light terminal theme would hide the words.
  message: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    backgroundColor: colors.chatCanvas
  }
}))
