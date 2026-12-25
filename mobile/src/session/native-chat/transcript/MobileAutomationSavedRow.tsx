import { useContext } from 'react'
import { useNow } from '../../../hooks/use-now'
import { Text, View } from 'react-native'
import {
  MobileNativeChatBotIdentityContext,
  MobileNativeChatBotWaitsContext
} from '../mobile-native-chat-bot-identity'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import {
  automationRowMark,
  waitRowLabel,
  waitRowStatus,
  waitRowThen,
  waitRowState,
  waitRowTime
} from '../../../../../src/shared/automations/automation-chat-row'
import { automationWhenText } from '../../../bots/core/mobile-bot-sheet-copy'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { typography } from '../../../theme/mobile-theme'
import {
  scaledType,
  stylesSheet as chatStylesSheet
} from './messages/mobile-native-chat-message-styles'
import { mobileNativeChatRowId } from './viewport/mobile-native-chat-reading-place'
import { stylesSheet } from './mobile-automation-run-row-styles'
import { MobileAutomationRowFrame } from './MobileAutomationRowFrame'
import { MobileWebhookSetupCard } from './bot-cards/MobileWebhookSetupCard'
import { automationHookId } from '../../../../../src/shared/automation-event-triggers'
import { nativeChatSavedAutomationDrawsWebhookCard } from '../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import {
  MobileAutomationRunMessage,
  useMobileAutomationRowWording
} from './MobileNativeChatAutomationRunRow'
import { useThemedStyles } from '../../../theme/themed-styles'

/** A transcript message's automation row (saved, a wait's ending, a run), or null for any other. */
export function mobileAutomationRow(
  message: NativeChatMessage,
  isUser: boolean,
  rowKey: string | undefined,
  fontScale: number
): React.JSX.Element | null {
  if (message.automationSaved || message.waitEnded) {
    return <MobileAutomationSavedMessage message={message} rowKey={rowKey} fontScale={fontScale} />
  }
  if (message.automationRunNotStarted || (isUser && message.automationRun)) {
    return <MobileAutomationRunMessage message={message} rowKey={rowKey} fontScale={fontScale} />
  }
  return null
}

/** A saved automation, a wait, or how a wait ended, as its row; opens to when it runs. */
export function MobileAutomationSavedMessage({
  message,
  rowKey,
  fontScale
}: {
  message: NativeChatMessage
  rowKey?: string
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const chat = useThemedStyles(chatStylesSheet)
  const t = useMobileTranslation()
  const automation = message.automationSaved?.automation ?? message.waitEnded?.automation
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const waits = useContext(MobileNativeChatBotWaitsContext)
  const wording = useMobileAutomationRowWording(
    automation ?? { dtstart: Number.MAX_SAFE_INTEGER, rrule: '' }
  )
  // A minute clock only while a deadline may still pass here, so the row turns Wait over then.
  const now = useNow(
    60_000,
    !message.savedWaitEnded && message.automationSaved?.automation.once?.by !== undefined
  )
  if (!automation) {
    return null
  }
  const { say } = wording
  const waitState = waitRowState(message, bot?.cancelledWaits, now, waits)
  const when = automationWhenText(automation, true, t)
  const by = waitState?.kind === 'waiting' ? waitState.once.by : undefined
  const preview =
    by !== undefined
      ? t('chat.automation.waitingUntil', 'Waiting until {{time}}', {
          time: wording.formatTime(by)
        })
      : waitState
        ? [waitRowLabel(waitState, say), waitRowStatus(automation, waitState, wording)]
            .filter(Boolean)
            .join(' · ')
        : [
            message.automationSaved?.change === 'updated'
              ? t('chat.automation.updated', 'Updated')
              : t('chat.automation.created', 'Created'),
            automation.enabled ? when : say('paused')
          ]
            .filter(Boolean)
            .join(' · ')
  const at = waitState ? waitRowTime(waitState, message.timestamp) : message.timestamp
  const meta = scaledType(typography.metaSize, fontScale, 4)
  // A wait keeps its row: its state and deadline matter more than a URL it can also start on. The
  // fold, row gaps and height estimate read the same rule, so the card is never folded away.
  const hookId = nativeChatSavedAutomationDrawsWebhookCard(message.automationSaved)
    ? automationHookId(automation)
    : null
  if (hookId) {
    // Its URL is what the user needs next, so a webhook automation is a card, not a folded row.
    return (
      <View style={chat.row} testID={mobileNativeChatRowId(rowKey ?? message.id)}>
        <MobileWebhookSetupCard hookId={hookId} name={automation.name} fontScale={fontScale} />
      </View>
    )
  }
  return (
    <View style={chat.row} testID={mobileNativeChatRowId(rowKey ?? message.id)}>
      <MobileAutomationRowFrame
        testID="automation-row"
        mark={automationRowMark(automation)}
        name={automation.name}
        preview={preview}
        timestamp={at}
        fontScale={fontScale}
        details={
          when || waitState?.kind === 'waiting' ? (
            <>
              {when ? (
                <>
                  {waitState ? <Text style={[styles.heading, meta]}>{say('waitsFor')}</Text> : null}
                  <Text style={[styles.quoteText, meta]}>{when}</Text>
                </>
              ) : null}
              {waitState?.kind === 'waiting' ? (
                <>
                  <Text style={[styles.heading, meta]}>{say('thenLine')}</Text>
                  <Text style={[styles.meta, meta]}>
                    {waitRowThen(automation, waitState.once, wording)}
                  </Text>
                </>
              ) : null}
            </>
          ) : null
        }
      />
    </View>
  )
}
