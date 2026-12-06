import { useState } from 'react'
import { ArrowUp, CircleStop, CornerDownRight, ListEnd } from 'lucide-react-native'
import type {
  NativeChatFollowUpBehavior,
  NativeChatSendFollowUp
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatSteerChordPreview } from '../../../../../../src/shared/native-chat/input/composer/use-native-chat-steer-chord-preview'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { triggerMediumImpact } from '../../../../platform/haptics/haptics'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import { IconButton } from '../../../../ui/components/IconButton'
import { Icon } from '../../../../ui/icon'
import { MotionSurface, Pressable } from '../../../../ui/primitives'
import { MobileNativeChatPendingDisc } from '../../input/MobileNativeChatPendingDisc'
import { pressScaleStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'

const FOLLOW_UP_ICON = { queue: ListEnd, steer: CornerDownRight } as const

/** Send, the same arrow as desktop at all times; while the agent works on a host that queues, holding it offers the other way when that would differ (desktop's Cmd/Ctrl+Enter). */
export function MobileNativeChatSendButton({
  canSend,
  sending,
  sendFollowUp,
  steerInterrupts = false,
  onSend
}: {
  canSend: boolean
  /** This composer's send is on its way. */
  sending: boolean
  sendFollowUp: NativeChatSendFollowUp | null
  /** Sending mid-turn cancels the running turn first. */
  steerInterrupts?: boolean
  onSend: (intent?: MobileNativeChatSendIntent) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const sendLabel = t('chat.composer.sendMessage', 'Send message')
  const label = {
    queue: t('chat.composer.sendQueue', 'Queue'),
    steer: steerInterrupts
      ? t('session.queuedMessageCardRow.interrupt', 'Interrupt & send')
      : t('chat.composer.sendSteer', 'Steer')
  }
  const hint = {
    queue: t('chat.composer.sendQueueHint', 'Runs after the current turn'),
    steer: steerInterrupts
      ? t(
          'session.queuedMessageCardRow.interruptHint',
          "Stop the agent's current turn and send this message now"
        )
      : t('chat.composer.sendSteerHint', 'Goes into what the agent is doing now')
  }
  const action = sendFollowUp?.action
  const choices: NativeChatFollowUpBehavior[] =
    action === 'queue' ? ['queue', 'steer'] : ['steer', 'queue']
  return (
    <>
      {sending ? (
        <MobileNativeChatPendingDisc label={sendLabel} variant="filled" />
      ) : (
        <IconButton
          icon={ArrowUp}
          variant="filled"
          accessibilityLabel={sendLabel}
          disabled={!canSend}
          onPress={() => onSend()}
          onLongPress={
            sendFollowUp?.offersChoice && canSend
              ? () => {
                  triggerMediumImpact()
                  setOpen(true)
                }
              : undefined
          }
        />
      )}
      <ActionSheetModal
        visible={open}
        onClose={() => setOpen(false)}
        actions={choices.map((choice) => ({
          id: choice,
          label: label[choice],
          hint: hint[choice],
          icon: choice === 'steer' && steerInterrupts ? CircleStop : FOLLOW_UP_ICON[choice],
          checked: choice === action,
          // Only the choice other than a tap's is the alternate; the send resolves it against the state then.
          onPress: () => (choice === action ? onSend() : onSend({ alternate: true }))
        }))}
      />
    </>
  )
}

/** Send while Cmd/Ctrl is held alone: what Cmd/Ctrl+Enter would do, as desktop shows it. */
export function MobileNativeChatSteerPreviewButton({
  preview,
  interrupts = false,
  onPress
}: {
  preview: NativeChatSteerChordPreview
  /** Sending mid-turn cancels the running turn first. */
  interrupts?: boolean
  onPress: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  // A press must leave focus in the field, or its focusout ends the preview before the press lands.
  const keepsField = useKeyboardPersistingTaps('always')
  const interruptsTurn = interrupts && (preview === 'steer' || preview === 'steer-queued')
  const label =
    preview === 'queue'
      ? t('chat.composer.sendQueue', 'Queue')
      : interruptsTurn
        ? t('session.queuedMessageCardRow.interrupt', 'Interrupt & send')
        : preview === 'steer'
          ? t('chat.composer.sendSteer', 'Steer')
          : t('chat.composer.sendSteerQueued', 'Steer queued')
  const PreviewIcon = preview === 'queue' ? ListEnd : interruptsTurn ? CircleStop : CornerDownRight
  // Drawn as IconButton's filled Send, since the press reads the click count.
  return (
    <Pressable
      ref={keepsField}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={(event) => {
        // As desktop: the action can change between a double-click's presses (Steer, then Steer queued).
        const native = event.nativeEvent
        const detail = 'detail' in native ? native.detail : undefined
        if (typeof detail !== 'number' || detail <= 1) {
          onPress()
        }
      }}
    >
      {({ pressed }) => (
        <MotionSurface
          className="size-11 items-center justify-center rounded-full bg-primary"
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          <Icon icon={PreviewIcon} size={24} color={colors.primaryForeground} />
        </MotionSurface>
      )}
    </Pressable>
  )
}
