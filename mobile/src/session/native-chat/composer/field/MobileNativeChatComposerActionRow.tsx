import type { ComponentProps, ReactNode, RefObject } from 'react'
import { View, type HostInstance, type TextInputInstance } from 'react-native'
import { tuiAgentDisplayName } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { NativeChatSendFollowUp } from '../../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { composerInputStylesSheet as inputStylesSheet } from '../../../../components/composer-input/composer-input-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type { MobileNativeChatSessionOptionPickersProps } from '../../input/session-options/MobileNativeChatSessionOptionPickers'
import type { useMobileNativeChatPickerPresentation } from '../../input/session-options/use-mobile-native-chat-picker-presentation'
import { MobileNativeChatComposerAttachButton } from '../attachments/MobileNativeChatComposerAttachButton'
import type { mobileNativeChatComposerModes } from '../commands/mobile-native-chat-composer-modes'
import type { MobileNativeChatStructuredComposer } from '../commands/mobile-native-chat-structured-composer'
import { MobileNativeChatComposerSendSlot } from '../delivery/MobileNativeChatComposerSendSlot'
import type { MobileNativeChatSendIntent } from '../delivery/mobile-native-chat-send'
import { MobileNativeChatDictationLeading } from '../dictation/MobileNativeChatDictationLeading'
import type { useMobileNativeChatComposerMenu } from '../menus/use-mobile-native-chat-composer-menu'
import type { MobileNativeChatSteerHead } from '../menus/use-mobile-native-chat-composer-tray'
import { MobileNativeChatComposerModeRow } from './MobileNativeChatComposerModeRow'
import { MobileNativeChatEditActions } from './MobileNativeChatEditActions'
import { mobileNativeChatComposerStylesSheet as stylesSheet } from './mobile-native-chat-composer-styles'
import type { MobileNativeChatSteerChordPreview } from './use-mobile-native-chat-steer-chord-preview'

export function MobileNativeChatComposerActionRow({
  collapsed,
  fade,
  roomReplies,
  sessionOptions,
  agent,
  modes,
  pickerState,
  focused,
  fieldRef,
  goalChip,
  structured,
  onAttachImage,
  isAttaching,
  disabled,
  offline,
  menu,
  mic,
  micActive,
  micStarting,
  micProcessing,
  micLive,
  cancelRef,
  editSession,
  value,
  draftScopeKey,
  attachmentCount,
  annotationCount,
  followUp,
  canSend,
  sending,
  sendDisabled,
  filesUploading,
  stop,
  steerChord,
  steerHead,
  onSend,
  onSlotWidth
}: {
  collapsed: boolean
  fade: ComponentProps<typeof MobileNativeChatComposerModeRow>['fade']
  roomReplies: ReactNode
  sessionOptions: MobileNativeChatSessionOptionPickersProps | null | undefined
  agent: string | null
  modes: ReturnType<typeof mobileNativeChatComposerModes>
  pickerState: ReturnType<typeof useMobileNativeChatPickerPresentation>
  focused: boolean
  fieldRef: RefObject<TextInputInstance | null>
  goalChip: ReactNode
  structured: MobileNativeChatStructuredComposer | null
  onAttachImage: (() => void) | undefined
  isAttaching: boolean
  disabled: boolean
  offline: boolean
  menu: ReturnType<typeof useMobileNativeChatComposerMenu>
  mic: ReactNode
  micActive: boolean
  micStarting: boolean | undefined
  micProcessing: boolean | undefined
  micLive: boolean
  cancelRef: RefObject<HostInstance | null>
  editSession: { cancel: () => void } | undefined
  value: string
  draftScopeKey: string | null | undefined
  attachmentCount: number
  annotationCount: number
  followUp: NativeChatSendFollowUp | null
  canSend: boolean
  sending: boolean
  sendDisabled: boolean
  filesUploading: boolean
  stop: { onStop?: () => void; held: boolean } | null
  steerChord: Pick<MobileNativeChatSteerChordPreview, 'preview' | 'runPreview'>
  steerHead: MobileNativeChatSteerHead | undefined
  onSend: (intent?: MobileNativeChatSendIntent, keepFocus?: boolean) => void
  onSlotWidth: (width: number) => void
}): React.JSX.Element {
  const inputStyles = useThemedStyles(inputStylesSheet)
  const styles = useThemedStyles(stylesSheet)

  return (
    <View
      style={[inputStyles.actionRow, collapsed && styles.pillActionRow]}
      testID="native-chat-composer-actions"
    >
      <MobileNativeChatDictationLeading {...{ micActive, micStarting, micProcessing, cancelRef }}>
        <MobileNativeChatComposerAttachButton
          onAttachImage={onAttachImage}
          onAttachFiles={structured?.onAttachFiles}
          structured={structured !== null}
          isAttaching={isAttaching}
          field={{ focused, ref: fieldRef }}
          disabled={disabled || offline}
          menu={menu}
          plan={modes.plan}
          onGoal={modes.onGoal}
        />
        {collapsed ? null : (
          <MobileNativeChatComposerModeRow
            fade={fade}
            roomReplies={roomReplies}
            sessionOptions={sessionOptions}
            title={tuiAgentDisplayName(agent ?? '') ?? undefined}
            context={modes.context}
            sendInFlight={sending || isAttaching}
            picker={pickerState}
            focused={focused}
            fieldRef={fieldRef}
            goalChip={goalChip}
          />
        )}
      </MobileNativeChatDictationLeading>
      {editSession ? mic : null}
      {editSession ? (
        <MobileNativeChatEditActions
          canSave={canSend}
          saving={sending}
          onCancel={editSession.cancel}
          onSave={() => onSend()}
        />
      ) : (
        <MobileNativeChatComposerSendSlot
          {...{
            value,
            draftScopeKey,
            attachmentCount,
            annotationCount,
            followUp,
            canSend,
            sending
          }}
          {...{ stop, mic, micLive, sendDisabled, steerChord, steerHead }}
          attaching={isAttaching || filesUploading || micLive}
          onSend={onSend}
          onWidth={onSlotWidth}
        />
      )}
    </View>
  )
}
