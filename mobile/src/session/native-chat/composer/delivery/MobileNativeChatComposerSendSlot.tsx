import { useContext, type ReactNode } from 'react'
import { mobileNativeChatComposerStylesSheet as stylesSheet } from '../field/mobile-native-chat-composer-styles'
import type { NativeChatSendFollowUp } from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { MobileNativeChatStopButton } from '../../input/MobileNativeChatStopButton'
import { NavRailButton } from '../../../../components/nav-bar/NavRailButton'
import type { MobileNativeChatComposerRail } from '../field/use-mobile-native-chat-composer-rail'
import { ComposerBackContext } from '../MobileNativeChatComposerSlot'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { ControlSwap } from '../../../../components/motion/ControlSwap'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { mobileNativeChatComposerShowsStop } from '../field/mobile-native-chat-composer-layout'
import {
  MobileNativeChatSendButton,
  MobileNativeChatSteerPreviewButton
} from './MobileNativeChatSendButton'
import type { MobileNativeChatSteerHead } from '../menus/use-mobile-native-chat-composer-tray'
import type { MobileNativeChatSteerChordPreview } from '../field/use-mobile-native-chat-steer-chord-preview'
import { useMobileNativeChatDictationFailed } from '../dictation/MobileNativeChatDictationLeading'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileStopAfterSendGuard } from './use-mobile-stop-after-send-guard'
import { MobileBotHomeClearButton } from '../commands/MobileBotHomeClearButton'
import { MobileBotHomeClearContext } from '../commands/mobile-bot-home-clear-context'

/** Send's slot outside a queued edit: the mic while empty or after a failed dictation, beside Send
 *  once a draft exists, beside Stop where Send can't deliver, or beside a held Cmd/Ctrl preview. */
export function MobileNativeChatComposerSendSlot({
  value,
  draftScopeKey,
  attachmentCount,
  followUp,
  steerHead,
  steerChord,
  canSend,
  sending,
  sendDisabled,
  attaching,
  stop,
  mic,
  micLive,
  rail,
  onSend,
  onWidth
}: {
  value: string
  draftScopeKey: string | null | undefined
  attachmentCount: number
  followUp: NativeChatSendFollowUp | null
  steerHead: MobileNativeChatSteerHead | undefined
  steerChord: Pick<MobileNativeChatSteerChordPreview, 'preview' | 'runPreview'>
  canSend: boolean
  sending: boolean
  sendDisabled: boolean
  /** An attachment or dictation still on its way. */
  attaching: boolean
  stop: { onStop?: () => void; held: boolean } | null
  /** The composer's mic; null where the chat has no dictation. */
  mic: ReactNode
  /** Dictation is starting, recording or transcribing: the mic keeps the slot. */
  micLive: boolean
  /** Which of the slot's buttons stand in the side strip instead. */
  rail: MobileNativeChatComposerRail
  onSend: (intent?: MobileNativeChatSendIntent, keepFocus?: boolean) => void
  /** The slot's width, which the idle pill's field stops short of. */
  onWidth: (width: number) => void
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const guardStop = useMobileStopAfterSendGuard(sending, draftScopeKey)
  const dictationFailed = useMobileNativeChatDictationFailed()
  const wasBack = useContext(ComposerBackContext)
  const homeClear = useContext(MobileBotHomeClearContext)
  const showsClear = homeClear?.state.visible === true && !rail.message
  const showsStop = mobileNativeChatComposerShowsStop({
    canStop: stop !== null && !micLive && !rail.stop,
    sendBlocked: sendDisabled,
    canSend,
    sending,
    editing: attaching,
    draft: value,
    attachmentCount
  })
  const stopping = showsStop && stop !== null
  const hasDraft = value.trim() !== '' || attachmentCount > 0
  // Send yields to the mic while empty or after a failed recording; once a draft exists, both sit side by side.
  const micHoldsSlot = dictationFailed || (!hasDraft && !sending)
  const preview =
    !micLive &&
    !dictationFailed &&
    steerChord.preview &&
    (steerChord.preview === 'steer-queued' || canSend)
  const control = stopping ? 'stop' : mic !== null && micHoldsSlot && !rail.message ? null : 'send'
  const stopButton = stop && (
    // Only this phone's own request holds Stop: a repeat is how a stuck stop escalates.
    <MobileNativeChatStopButton
      onStop={guardStop(stop.onStop)}
      held={stop.held}
      recording={micLive}
    />
  )
  return (
    <ReadFirst
      inBox
      style={[
        styles.trailingControls,
        rail.message && !showsClear && styles.trailingControlsBesideRail
      ]}
      onLayout={(event) => onWidth(event.nativeEvent.layout.width)}
    >
      {showsClear && homeClear ? (
        <MobileBotHomeClearButton
          state={homeClear.state}
          disabledByComposer={micLive || sending}
          onPress={homeClear.requestClear}
        />
      ) : null}
      {/* Fixed child slot so a held mic is never remounted when Send, Stop or a preview comes or goes mid-hold. */}
      {mic}
      {rail.stop && stopButton ? (
        <NavRailButton slot="stop">
          <ReadFirst>{stopButton}</ReadFirst>
        </NavRailButton>
      ) : null}
      {preview && steerChord.preview ? (
        // As desktop, the preview takes Send's slot at once, with no ease.
        <MobileNativeChatSteerPreviewButton
          preview={steerChord.preview}
          interrupts={steerHead?.interrupts === true}
          onPress={() => {
            if (wasBack()) {
              steerChord.runPreview()
            }
          }}
        />
      ) : control ? (
        <ControlSwap swapKey={control}>
          {control === 'stop' ? (
            stopButton
          ) : (
            <MobileNativeChatSendButton
              canSend={canSend}
              sending={sending}
              sendFollowUp={followUp}
              steerInterrupts={steerHead?.interrupts === true}
              onSend={(intent) => {
                if (wasBack()) {
                  onSend(intent)
                }
              }}
              rail={rail.message}
            />
          )}
        </ControlSwap>
      ) : null}
    </ReadFirst>
  )
}
