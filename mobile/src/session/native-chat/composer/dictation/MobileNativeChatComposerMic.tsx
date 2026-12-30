import { TouchableOpacity, type HostInstance } from 'react-native'
import { useContext, type RefObject } from 'react'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import { dictationControlsCopy } from '../../../../dictation/mobile-dictation-controls-copy'
import {
  MobileDictationMicIcon,
  MobileDictationRetryButton
} from '../../../../dictation/MobileDictationLiveControls'
import { useMobileDictationCancelDrop } from '../../../../dictation/use-mobile-dictation-cancel-drop'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  heldPressDelay,
  heldPressStyle,
  keepHeldPressThroughLongPress,
  useHeldPressMenu
} from '../../../../platform/held-press-long-press'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet as inputStylesSheet
} from '../../../../components/composer-input/composer-input-styles'
import { MobileNativeChatControlSwap } from '../../input/mobile-native-chat-control-swap'
import { focusMobileNativeChatTextDestination } from '../drafts/mobile-native-chat-draft-inputs'
import { feedback } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'

export type MobileNativeChatMicProps = {
  onMicPress?: () => void
  /** Starting or recording: the mic is live and its release must reach the hook. */
  micActive?: boolean
  /** Waiting on the host; speech is already held, and a tap stops once recording begins. */
  micStarting?: boolean
  /** Transcribing after stop; taps are ignored until the transcript lands. */
  micProcessing?: boolean
  dictationMode?: string
  onMicPressIn?: () => void
  onMicPressOut?: () => void
}

export function MobileNativeChatComposerMic({
  onMicPress,
  micActive = false,
  micStarting = false,
  micProcessing = false,
  dictationMode = 'toggle',
  onMicPressIn,
  onMicPressOut,
  cancelRef,
  targetScope,
  disabled,
  filled = false,
  prominent = false
}: MobileNativeChatMicProps & {
  disabled: boolean
  /** On the control fill, like + beside it; a comment box's mic stays bare. */
  filled?: boolean
  /** The launcher's, larger and at full strength. */
  prominent?: boolean
  // The composer's ✕ that a held mic may be released over.
  cancelRef?: RefObject<HostInstance | null>
  /** Claims dictation for this composer's draft when starting from an unfocused field. */
  targetScope?: string | null
}): React.JSX.Element {
  const inputStyles = useThemedStyles(inputStylesSheet)
  const t = useMobileTranslation()
  const live = useContext(MobileDictationLiveContext)
  const release = useMobileDictationCancelDrop(cancelRef, live?.cancel, onMicPressOut)
  // Focus taken from the field closes the keyboard, and the mic's blur ends a held press.
  const keepsField = useKeyboardPersistingTaps('always')
  const unavailable = disabled && !micActive
  const { menuKey, capture, ref, releaseEvent } = useHeldPressMenu(
    dictationMode === 'hold' && !unavailable,
    keepsField
  )
  // RN Web forwards both props to the view. Safari needs an explicit tab stop.
  const webProps = { tabIndex: unavailable ? -1 : 0, onStartShouldSetResponderCapture: capture }
  const start = (run: (() => void) | undefined) =>
    run &&
    (() => {
      if (targetScope && !micActive && !micStarting && !micProcessing) {
        focusMobileNativeChatTextDestination(targetScope)
      }
      run()
    })
  if (live?.failureReason != null) {
    return <MobileDictationRetryButton onRetry={live.retry} labelled />
  }
  return (
    <TouchableOpacity
      key={menuKey}
      ref={ref}
      accessibilityRole="button"
      aria-busy={micStarting || micProcessing}
      accessibilityLabel={dictationControlsCopy.mic(
        {
          starting: micStarting,
          active: micActive,
          processing: micProcessing
        },
        t
      )}
      activeOpacity={feedback.pressedOpacity}
      style={[
        filled ? inputStyles.controlButton : inputStyles.ghostButton,
        dictationMode === 'hold' && heldPressStyle
      ]}
      // Hold mode is walkie-talkie (press-in/out); toggle mode taps.
      {...(dictationMode === 'hold' && heldPressDelay)}
      onPress={dictationMode === 'hold' ? undefined : start(onMicPress)}
      onPressIn={dictationMode === 'hold' ? start(onMicPressIn) : undefined}
      onPressOut={dictationMode === 'hold' ? (event) => release(releaseEvent(event)) : undefined}
      onLongPress={dictationMode === 'hold' ? keepHeldPressThroughLongPress : undefined}
      // An answer card scrolls its recording controls into view under the finger.
      rejectResponderTermination={dictationMode === 'hold'}
      disabled={unavailable}
      {...webProps}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
    >
      {/* The icon swaps on press; as the page's touch target, its removal would send
            touchend to a detached node and lose the release. */}
      <MobileNativeChatControlSwap
        swapKey={micProcessing ? 'processing' : micActive ? 'active' : 'idle'}
        icon
      >
        <MobileDictationMicIcon
          active={micActive}
          processing={micProcessing}
          micSize={prominent ? 21 : 19}
          micStroke={2}
          prominent={prominent}
        />
      </MobileNativeChatControlSwap>
    </TouchableOpacity>
  )
}
