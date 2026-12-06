import type { HostInstance } from 'react-native'
import { useContext, type RefObject } from 'react'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import { dictationControlsCopy } from '../../../../dictation/mobile-dictation-controls-copy'
import {
  MobileDictationMicIcon,
  MobileDictationRetryButton
} from '../../../../dictation/MobileDictationLiveControls'
import { useMobileDictationCancelDrop } from '../../../../dictation/use-mobile-dictation-cancel-drop'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { keepHeldPressThroughLongPress } from '../../../../platform/held-press-long-press'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import { MotionSurface, Pressable } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { MobileNativeChatControlSwap } from '../../input/mobile-native-chat-control-swap'
import { focusMobileNativeChatTextDestination } from '../drafts/mobile-native-chat-draft-inputs'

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
  filled = false
}: MobileNativeChatMicProps & {
  disabled: boolean
  /** On the control fill, like + beside it; a comment box's mic stays bare. */
  filled?: boolean
  // The composer's ✕ that a held mic may be released over.
  cancelRef?: RefObject<HostInstance | null>
  /** Claims dictation for this composer's draft when starting from an unfocused field. */
  targetScope?: string | null
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const live = useContext(MobileDictationLiveContext)
  const release = useMobileDictationCancelDrop(cancelRef, live?.cancel, onMicPressOut)
  // Focus taken from the field closes the keyboard, and the mic's blur ends a held press.
  const keepsField = useKeyboardPersistingTaps('always')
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
    <Pressable
      ref={keepsField}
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
      // Hold mode is walkie-talkie (press-in/out); toggle mode taps.
      onPress={dictationMode === 'hold' ? undefined : start(onMicPress)}
      onPressIn={dictationMode === 'hold' ? start(onMicPressIn) : undefined}
      onPressOut={dictationMode === 'hold' ? release : undefined}
      onLongPress={dictationMode === 'hold' ? keepHeldPressThroughLongPress : undefined}
      disabled={disabled && !micActive}
    >
      {({ pressed }) => (
        // IconButton's tonal (beside +) or plain look, drawn here for the held press it can't take.
        <MotionSurface
          className="size-11 items-center justify-center rounded-full"
          style={
            filled
              ? pressFillStyle(pressed, colors.fillPressed, colors.fill)
              : pressFillStyle(pressed, colors.fillPressed)
          }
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
              micSize={24}
              micStroke={1.5}
            />
          </MobileNativeChatControlSwap>
        </MotionSurface>
      )}
    </Pressable>
  )
}
