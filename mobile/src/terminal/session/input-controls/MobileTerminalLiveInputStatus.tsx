import { useContext, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { TailClippedText } from '../../../components/list/TailClippedText'
import { codeFontFamily } from '../../../theme/mobile-code-font'
import { Text } from '../../../ui/components/Text'
import { cn, View } from '../../../ui/primitives'
import { textStyles } from '../../../ui/theme/tokens'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import {
  mobileDictationStatusTitle,
  type MobileDictationStatusFlags
} from '../../../dictation/MobileDictationStatusAnnouncement'
import { MobileDictationLiveContext } from '../../../dictation/mobile-dictation-live-context'
import {
  MobileDictationCancelButton,
  MobileDictationFailureNote,
  MobileDictationFinishingNote,
  MobileDictationRecordingMeter
} from '../../../dictation/MobileDictationLiveControls'

type MobileTerminalLiveInputStatusProps = {
  readonly dictation: MobileDictationStatusFlags
  readonly cancelRef: RefObject<HostInstance | null>
  readonly dictationMode: string | undefined
  readonly isAttaching: boolean
  // Words heard so far that will be typed into this terminal.
  readonly heard: string
}

/** Shows transient recording/upload status over the field; only its ✕ takes touches. */
export function MobileTerminalLiveInputStatus({
  dictation,
  cancelRef,
  dictationMode,
  isAttaching,
  heard
}: MobileTerminalLiveInputStatusProps) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const live = useContext(MobileDictationLiveContext)
  const dictationTitle = mobileDictationStatusTitle(dictation, t)
  if (live?.failureReason != null) {
    return (
      <View className={cn(STATUS_CLASS, 'pl-1')} pointerEvents="box-none">
        <MobileDictationCancelButton onCancel={live.cancel} compact discards />
        <View className={LINE_CLASS} pointerEvents="none">
          <MobileDictationFailureNote reason={live.failureReason} compact />
        </View>
      </View>
    )
  }
  if (!dictationTitle) {
    return isAttaching ? (
      <View className={cn(STATUS_CLASS, 'px-3')} pointerEvents="none">
        <Text tone="muted" numberOfLines={1} className="flex-1">
          {t('session.terminalLiveInputStatus.uploading', 'Uploading…')}
        </Text>
      </View>
    ) : null
  }
  // Live input can't type into the terminal until the text is final, so the newest words show here.
  const detail =
    heard ||
    (dictation.isRecording
      ? dictationMode === 'hold'
        ? t('session.terminalLiveInputStatus.releaseMicHint', 'Release mic to stop')
        : dictationTitle
      : dictation.isStarting
        ? t('session.terminalLiveInputStatus.preparingMic', 'Preparing microphone')
        : '')
  return (
    <View className={cn(STATUS_CLASS, 'pl-1')} pointerEvents="box-none">
      {live ? (
        <MobileDictationCancelButton onCancel={live.cancel} targetRef={cancelRef} compact />
      ) : null}
      <View className={LINE_CLASS} pointerEvents="none">
        <View className="flex-1">
          {/* Paper mono (13/18): the newest words in foreground, hints in muted. */}
          <TailClippedText
            style={{
              ...textStyles.footnote,
              fontFamily: codeFontFamily,
              color: heard ? colors.foreground : colors.mutedForeground
            }}
          >
            {detail}
          </TailClippedText>
        </View>
        {live === null ? null : dictation.isRecording ? (
          <MobileDictationRecordingMeter
            meter={live.meter}
            engine={live.engine}
            computerName={live.computerName}
            dotSize={3.5}
          />
        ) : dictation.isProcessing ? (
          <MobileDictationFinishingNote engine={live.engine} computerName={live.computerName} />
        ) : null}
      </View>
    </View>
  )
}

// Covers the field in place, with its radius-md corners, so the dock and the PTY keep their height.
const STATUS_CLASS = 'absolute inset-0 flex-row items-center gap-2 rounded-md bg-card pr-3'
const LINE_CLASS = 'min-w-0 flex-1 flex-row items-center gap-2'
