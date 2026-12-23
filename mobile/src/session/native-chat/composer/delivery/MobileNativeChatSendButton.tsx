import { useState } from 'react'
import { Pressable } from 'react-native'
import { CircleStop, CornerDownRight, ListEnd, Zap } from 'lucide-react-native'
import type {
  NativeChatFollowUpBehavior,
  NativeChatSendFollowUp
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatSteerChordPreview } from '../../../../../../src/shared/native-chat/input/composer/use-native-chat-steer-chord-preview'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { ComposerSendButton } from '../../../../components/composer-input/ComposerSendButton'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet
} from '../../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { useThemedStyles } from '../../../../theme/themed-styles'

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
  const label: Record<NativeChatFollowUpBehavior, string> = {
    queue: t('chat.composer.sendQueue', 'Queue'),
    steer: steerInterrupts
      ? t('session.queuedMessageCardRow.interrupt', 'Interrupt & send')
      : t('chat.composer.sendSteer', 'Steer'),
    interrupt: t('session.queuedMessageCardRow.interrupt', 'Interrupt & send')
  }
  const hint: Record<NativeChatFollowUpBehavior, string> = {
    queue: t('chat.composer.sendQueueHint', 'Runs after the current turn'),
    steer: steerInterrupts
      ? t(
          'session.queuedMessageCardRow.interruptHint',
          "Stop the agent's current turn and send this message now"
        )
      : t('chat.composer.sendSteerHint', 'Goes into what the agent is doing now'),
    interrupt: t(
      'session.queuedMessageCardRow.interruptHint',
      "Stop the agent's current turn and send this message now"
    )
  }
  const action = sendFollowUp?.action
  const choices: NativeChatFollowUpBehavior[] =
    action === 'queue' ? ['queue', 'steer'] : ['steer', 'queue']
  if (sendFollowUp?.offersInterrupt && !steerInterrupts) {
    choices.push('interrupt')
  }
  return (
    <>
      <ComposerSendButton
        onPress={() => onSend()}
        onLongPress={sendFollowUp?.offersChoice && canSend ? () => setOpen(true) : undefined}
        canSend={canSend}
        sending={sending}
        label={t('chat.composer.sendMessage', 'Send message')}
      />
      <ActionSheetModal
        visible={open}
        onClose={() => setOpen(false)}
        actions={choices.map((choice) => ({
          id: choice,
          label: label[choice],
          hint: hint[choice],
          icon:
            choice === 'interrupt'
              ? Zap
              : choice === 'steer' && steerInterrupts
                ? CircleStop
                : FOLLOW_UP_ICON[choice],
          checked: choice === action,
          onPress: () =>
            choice === 'interrupt'
              ? onSend({ interrupt: true })
              : choice === action
                ? onSend()
                : onSend({ alternate: true })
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
  const inputStyles = useThemedStyles(composerInputStylesSheet)
  const colors = useMobileColors()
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
  const Icon = preview === 'queue' ? ListEnd : interruptsTurn ? CircleStop : CornerDownRight
  return (
    <Pressable
      ref={keepsField}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [inputStyles.sendButton, pressed && inputStyles.pressed]}
      onPress={(event) => {
        // As desktop: the action can change between a double-click's presses (Steer, then Steer queued).
        const native = event.nativeEvent
        const detail = 'detail' in native ? native.detail : undefined
        if (typeof detail !== 'number' || detail <= 1) {
          onPress()
        }
      }}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
    >
      <Icon size={19} color={colors.bgBase} strokeWidth={2.4} />
    </Pressable>
  )
}
