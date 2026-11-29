import { createContext, useContext, useSyncExternalStore } from 'react'
import {
  createMembershipStore,
  type MembershipStore
} from '../../../../../../src/shared/collections/membership-store'
import { Pressable, Text, View } from 'react-native'
import { Pencil, Trash2 } from 'lucide-react-native'
import { queuedMessageCardSendNowAction } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import {
  MobileQueuedSendNowIcon,
  mobileQueuedSendNowCopy
} from '../../input/queued-messages/MobileQueuedMessageSendNow'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'
import type { MobileQueuedCardActions } from '../../input/queued-messages/mobile-queued-card-actions'
import type { MobileQueuedMessageEdit } from '../../input/queued-messages/use-mobile-structured-queued-message-controls'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

/** Other agents' waiting mail, drawn after the chat's live activity instead of as cards, and its
 *  actions, kept apart so a new arrival redraws no other row's buttons. */
export type MobileWaitingAgentMail = {
  rows: readonly NativeChatMessage[]
  actions: MobileWaitingAgentMailActionsValue
}

export type MobileWaitingAgentMailActionsValue = {
  /** The queued cards' guard: one action per message at a time. */
  actions: MobileQueuedCardActions
  /** Opens a waiting message in the queue's editor above the composer. */
  edit: MobileQueuedMessageEdit | undefined
  /** Which rows offer Edit. */
  editable: MembershipStore
  send: (messageId: string) => Promise<boolean>
  delete: (messageId: string) => Promise<boolean>
  agentWorking: boolean
  /** Sending into the running turn cancels it first: Steer reads Interrupt & send. */
  steerInterrupts: boolean
  /** Stop is ending the turn: nothing steers into it. */
  steerHeld: boolean
}

/** The chat's queue actions, for other agents' mail the transcript draws while it waits. */
export const MobileWaitingAgentMailContext =
  createContext<MobileWaitingAgentMailActionsValue | null>(null)

// No further than half the gap to a neighbouring button, beside it or in the next row: a tap
// meant for one must never land on another's Delete, which withdraws that unsent message.
const ACTION_HIT_SLOP = { top: 6, bottom: 6, left: 2, right: 2 }

const NOT_EDITABLE: MembershipStore = createMembershipStore(() => false)

/** Steer (Send while idle), Edit and Delete on a waiting agent message, as its queued card offered. */
export function MobileWaitingAgentMailActions({
  queuedMessageId
}: {
  queuedMessageId: string
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const t = useMobileTranslation()
  const actions = useContext(MobileWaitingAgentMailContext)
  const store = actions?.editable ?? NOT_EDITABLE
  const readEditable = (): boolean => store.has(queuedMessageId)
  const editable = useSyncExternalStore(store.subscribe, readEditable, readEditable)
  if (!actions) {
    return null
  }
  const busy = actions.actions.busyIds.has(queuedMessageId)
  const run = (action: (messageId: string) => Promise<boolean>) =>
    actions.actions.run(queuedMessageId, action)
  const sendNow = queuedMessageCardSendNowAction(
    { hold: 'turn' },
    actions.agentWorking,
    actions.steerInterrupts
  )
  const sendNowCopy = mobileQueuedSendNowCopy(sendNow, t)
  const sendDisabled = busy || actions.steerHeld
  return (
    <View style={styles.actions}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: sendDisabled }}
        accessibilityLabel={sendNowCopy.hint}
        hitSlop={ACTION_HIT_SLOP}
        disabled={sendDisabled}
        onPress={() => run(actions.send)}
        style={({ pressed }) => [
          queuedMessageStyles.steerPill,
          styles.pill,
          pressed && queuedMessageStyles.pressed,
          sendDisabled && styles.disabled
        ]}
      >
        <MobileQueuedSendNowIcon action={sendNow} color={colors.textPrimary} />
        <Text style={queuedMessageStyles.steerLabel}>{sendNowCopy.label}</Text>
      </Pressable>
      {actions.edit && editable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          accessibilityLabel={t('chat.queuedMessages.editMessage', 'Edit message')}
          hitSlop={ACTION_HIT_SLOP}
          disabled={busy}
          onPress={() => run((messageId) => actions.edit!(messageId))}
          style={({ pressed }) => [
            styles.delete,
            pressed && queuedMessageStyles.pressed,
            busy && styles.disabled
          ]}
        >
          <Pencil size={14} color={colors.textSecondary} strokeWidth={2} />
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: busy }}
        accessibilityLabel={t('common.delete', 'Delete')}
        hitSlop={ACTION_HIT_SLOP}
        disabled={busy}
        onPress={() => run(actions.delete)}
        style={({ pressed }) => [
          styles.delete,
          pressed && queuedMessageStyles.pressed,
          busy && styles.disabled
        ]}
      >
        <Trash2 size={14} color={colors.textSecondary} strokeWidth={2} />
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  actions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  // The queue cards' greyed-out look while an action is on its way.
  disabled: { opacity: 0.5 },
  // Sized to the row's line, so a waiting row is as tall as the delivered row that replaces it.
  pill: { minHeight: 20, paddingHorizontal: 8 },
  delete: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10
  }
}))
