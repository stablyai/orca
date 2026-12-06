import { useContext, type ReactNode, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { View } from '../../../../ui/primitives'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import {
  MobileDictationCancelButton,
  MobileDictationFailureNote,
  MobileDictationFinishingNote,
  MobileDictationRecordingMeter
} from '../../../../dictation/MobileDictationLiveControls'

const LEADING_CLASS = 'min-w-0 flex-1 flex-row items-center gap-2'

// While dictating, the row's leading side swaps attach and the pickers for ✕ and the meter (or a kept failure), so the composer keeps its height.
export function MobileNativeChatDictationLeading({
  micActive,
  micStarting = false,
  micProcessing = false,
  cancelRef,
  children
}: {
  micActive: boolean
  micStarting?: boolean
  micProcessing?: boolean
  cancelRef: RefObject<HostInstance | null>
  children: ReactNode
}): React.JSX.Element {
  const live = useContext(MobileDictationLiveContext)
  if (live?.failureReason != null) {
    return (
      <View className={LEADING_CLASS}>
        <MobileDictationCancelButton onCancel={live.cancel} discards />
        <MobileDictationFailureNote reason={live.failureReason} />
      </View>
    )
  }
  if (!live || (!micActive && !micProcessing)) {
    return <View className={LEADING_CLASS}>{children}</View>
  }
  return (
    <View className={LEADING_CLASS}>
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
