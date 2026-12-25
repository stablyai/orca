import { Pressable } from 'react-native'
import { ArrowRightLeft } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { feedback, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { liveRailWorkerName } from './mobile-native-chat-live-rail-copy'
import { liveRailWorkerMovable, type LiveRailWorker } from './mobile-native-chat-live-rail-model'

/** The running sheet's per-worker button that moves it to another computer. */
export function MobileNativeChatWorkerMoveButton({
  worker,
  onMove
}: {
  worker: LiveRailWorker
  onMove: (worker: LiveRailWorker) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(
        'components.native-chat.workerDock.moveName',
        'Move {{name}} to another computer',
        { name: liveRailWorkerName(worker) }
      )}
      hitSlop={spacing.sm}
      style={({ pressed }) => [styles.move, pressed && styles.pressed]}
      onPress={() => onMove(worker)}
    >
      <ArrowRightLeft size={16} color={colors.textMuted} strokeWidth={2} />
    </Pressable>
  )
}

/** The move button, while the worker still runs somewhere it can move from and the host offers somewhere to go. */
export function workerMoveButton(
  worker: LiveRailWorker,
  onMove: ((worker: LiveRailWorker) => void) | null,
  settled: boolean
): React.JSX.Element | null {
  return onMove && !settled && liveRailWorkerMovable(worker) ? (
    <MobileNativeChatWorkerMoveButton worker={worker} onMove={onMove} />
  ) : null
}

const stylesSheet = themedStyleSheet(() => ({
  move: { padding: spacing.xs },
  pressed: { opacity: feedback.pressedOpacity }
}))
