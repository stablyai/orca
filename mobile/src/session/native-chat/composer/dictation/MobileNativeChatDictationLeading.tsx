import { useContext, type ReactNode, type RefObject } from 'react'
import { View, type HostInstance } from 'react-native'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import { dictationControlsCopy } from '../../../../dictation/mobile-dictation-controls-copy'
import {
  MobileDictationAutoSendNote,
  MobileDictationCancelButton,
  MobileDictationFailureNote,
  MobileDictationFinishingNote,
  MobileDictationRecordingMeter
} from '../../../../dictation/MobileDictationLiveControls'
import { mobileNativeChatComposerStylesSheet } from '../field/mobile-native-chat-composer-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { useMobileNativeChatComposerAutoSend } from './use-mobile-native-chat-composer-auto-send'

// While dictating, the row's leading side swaps attach and the pickers for ✕ and the meter (or a kept failure, or the send countdown), so the composer keeps its height.
export function MobileNativeChatDictationLeading({
  micActive,
  micStarting = false,
  micProcessing = false,
  cancelRef,
  autoSend,
  children
}: {
  micActive: boolean
  micStarting?: boolean
  micProcessing?: boolean
  cancelRef: RefObject<HostInstance | null>
  /** Absent where a dictation never sends on its own, such as an item's comment box. */
  autoSend?: Pick<ReturnType<typeof useMobileNativeChatComposerAutoSend>, 'countdown' | 'withdraw'>
  children: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatComposerStylesSheet)
  const t = useMobileTranslation()
  const live = useContext(MobileDictationLiveContext)
  if (live?.failureReason != null) {
    return (
      <View style={styles.leadingControls}>
        <MobileDictationCancelButton onCancel={live.cancel} discards />
        <MobileDictationFailureNote reason={live.failureReason} />
      </View>
    )
  }
  if (autoSend?.countdown) {
    return (
      <View style={styles.leadingControls}>
        <MobileDictationCancelButton
          onCancel={autoSend.withdraw}
          label={dictationControlsCopy.cancelSending(t)}
        />
        <MobileDictationAutoSendNote
          key={autoSend.countdown.deadline}
          deadline={autoSend.countdown.deadline}
        />
      </View>
    )
  }
  if (!live || (!micActive && !micProcessing)) {
    return <View style={styles.leadingControls}>{children}</View>
  }
  return (
    <View style={styles.leadingControls}>
      <MobileDictationCancelButton onCancel={live.cancel} targetRef={cancelRef} />
      {micProcessing ? (
        <MobileDictationFinishingNote engine={live.engine} computerName={live.computerName} />
      ) : micStarting ? null : (
        <MobileDictationRecordingMeter
          meter={live.meter}
          engine={live.engine}
          computerName={live.computerName}
          dotSize={5}
        />
      )}
    </View>
  )
}

// A dictation failed with its recording kept: Send gives its room to Retry.
export function useMobileNativeChatDictationFailed(): boolean {
  return useContext(MobileDictationLiveContext)?.failureReason != null
}
