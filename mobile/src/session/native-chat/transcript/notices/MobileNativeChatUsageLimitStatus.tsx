import { useContext, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Gauge } from 'lucide-react-native'
import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard } from '../kit/MobileNativeChatCard'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetGroups,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatLongPressContent } from '../message-content/MobileNativeChatLongPressContent'
import { mobileNativeChatToneInk } from '../kit/MobileNativeChatStatusCard'
import {
  nativeChatUsageLimitClock,
  nativeChatUsageLimitMeta,
  nativeChatUsageLimitReached
} from './native-chat-usage-limit-copy'
import {
  useUsageLimitTimePassed,
  type MobileNativeChatUsageLimit
} from '../../status/use-mobile-native-chat-usage-limit'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { failToast } from '../../../../components/feedback/fail-toast'
import { triggerError } from '../../../../platform/haptics/haptics'

/** Which times the card names and acts on; only the current limit's card has `actions`. */
function useLimitTimes(actions: MobileNativeChatUsageLimit | null, resetsAt: number | undefined) {
  const live = actions !== null
  const picked = actions?.picked ?? null
  // Continue applies at the cut's own reset, or earlier once the host says the chat moved accounts;
  // a move onto an account itself out of quota waits for that account, even past this reset.
  const movedOutOfQuota = actions?.limitedAccount !== undefined
  const resetAt =
    resetsAt !== undefined && actions?.continueAt !== undefined
      ? movedOutOfQuota
        ? actions.continueAt
        : Math.min(resetsAt, actions.continueAt)
      : resetsAt
  const resetPassed = useUsageLimitTimePassed(resetAt, live)
  // The card names the time the host waits for.
  const shownAt = actions?.continueAt ?? resetsAt
  const sameTime = shownAt === resetAt
  const shownLaterPassed = useUsageLimitTimePassed(sameTime ? undefined : shownAt, live)
  const shownPassed = sameTime ? resetPassed : shownLaterPassed
  const pickedTryDue = useUsageLimitTimePassed(picked?.autoAt, live)
  const switchPassed = useUsageLimitTimePassed(actions?.switchAt, live)
  if (picked) {
    return {
      resetPassed: true,
      shownAt: pickedTryDue ? undefined : picked.autoAt,
      shownPassed: false,
      switchAt: undefined,
      movedFree: false
    }
  }
  return {
    resetPassed,
    shownAt,
    shownPassed,
    switchAt: switchPassed ? undefined : actions?.switchAt,
    // Free on another account before this limit's own reset: neither that reset nor "Reset" is true.
    movedFree:
      shownPassed && !movedOutOfQuota && shownAt !== undefined && shownAt < (resetsAt ?? Infinity)
  }
}

/** The card's muted line. A picked account's card names only a try the host has planned. */
function usageLimitCardMeta(
  card: {
    picked: Pick<MobileNativeChatUsageLimit, 'autoContinue' | 'autoContinuePending'> | null
    movedFree: boolean
    clock: string | null
    status: Parameters<typeof nativeChatUsageLimitMeta>[0]
  },
  t: Translate,
  locale: string
): string | null {
  if (card.picked) {
    const on = card.picked.autoContinuePending ?? card.picked.autoContinue === 'scheduled'
    return on && card.clock
      ? t('chat.usageLimit.continuesAt', 'Continues at {{time}}', { time: card.clock })
      : null
  }
  return card.movedFree ? null : nativeChatUsageLimitMeta(card.status, t, locale)
}

/**
 * A usage stop is a pause, not an error: one line while it will go on by itself, and a card only when
 * going on is up to you. The host's automatic continue is a switch behind either.
 */
export function MobileNativeChatUsageLimitCard({
  notice,
  fontScale,
  onLongPress,
  details
}: {
  notice: NativeChatTextBlock
  fontScale: number
  onLongPress?: () => void
  details?: ReactNode
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { usageLimit, openAccounts, openAntigravityAccounts, toast } = useContext(
    MobileNativeChatNoticeContext
  )
  const sheet = useMobileNativeChatDetailsSheet()
  // Kept once shown: Switch account opens as it slides away, by when the limit may offer nothing.
  const [shownSheet, setShownSheet] = useState(false)
  // Views without a toast (a shared agent's chat) say a refused change on the card instead.
  const [failed, setFailed] = useState(false)
  const failure = readWholeAgentSessionFailureFact(notice.failure)
  const limit = failure?.kind === 'usageLimitReached' ? failure.usageLimit : undefined
  const resetsAt = limit?.resetsAt
  const actions =
    failure?.kind === 'usageLimitReached' &&
    notice.usageLimitTurnItemId !== undefined &&
    usageLimit?.turnItemId === notice.usageLimitTurnItemId
      ? usageLimit
      : null
  const { resetPassed, shownAt, shownPassed, switchAt, movedFree } = useLimitTimes(
    actions,
    resetsAt
  )
  if (failure?.kind !== 'usageLimitReached') {
    return null
  }
  const title = nativeChatUsageLimitReached(limit, t)
  // The limit shows at once; its actions wait for the host's answer for this cut, then draw together.
  const answered = actions?.canSwitchAccount !== undefined ? actions : null
  const switchAccount = answered?.antigravityAccounts
    ? (openAntigravityAccounts ?? null)
    : answered?.canSwitchAccount
      ? (openAccounts ?? null)
      : null
  // The card waits until the reset it names; Continue may apply sooner, at the cut's own reset.
  const waiting = !shownPassed
  const continueNow = answered !== null && resetPassed ? answered.continueNow : null
  // Past the reset the host may still queue the send for minutes; it can be stopped until it goes.
  const auto =
    answered?.autoContinue && (waiting || answered.autoContinue === 'scheduled') ? answered : null
  const autoOn = auto ? (auto.autoContinuePending ?? auto.autoContinue === 'scheduled') : false
  const setAuto = auto?.setAutoContinue ?? null
  const failedText = t(
    'chat.usageLimit.autoContinueFailed',
    "Couldn't change auto-continue. Try again."
  )
  const flip = (on: boolean): void => {
    setFailed(false)
    void setAuto?.(on).then((ok) => {
      if (!ok) {
        if (toast) {
          failToast(toast, failedText)
        } else {
          triggerError()
          setFailed(true)
        }
      }
    })
  }
  const hasDetails = details !== undefined && details !== null && details !== false
  const ink = mobileNativeChatToneInk(colors, shownPassed ? 'neutral' : 'amber')
  const clockAt = autoOn ? (switchAt ?? shownAt) : shownAt
  const clock = clockAt === undefined ? null : nativeChatUsageLimitClock(clockAt, locale)
  const meta = usageLimitCardMeta(
    {
      picked: actions?.picked ? actions : null,
      movedFree,
      clock,
      status: { at: shownAt, passed: shownPassed, limitedAccount: actions?.limitedAccount }
    },
    t,
    locale
  )
  const continuesItself = autoOn && continueNow === null
  const mark = (size: number) => <Gauge size={size} color={ink} strokeWidth={2} />
  const settable = auto !== null && setAuto !== null && auto.autoContinuePending === null
  const waits =
    !continuesItself && (auto !== null || switchAccount !== null || continueNow !== null)
  const hasSheet = hasDetails || auto !== null || (continuesItself && switchAccount !== null)
  const showSheet = () => {
    setShownSheet(true)
    sheet.show()
  }
  const refused = failed && !toast ? failedText : null
  const line = (
    <MobileNativeChatNotificationRow
      leading={mark(NOTIFICATION_MARK)}
      title={title}
      preview={
        refused ??
        (continuesItself && waiting && clock
          ? t('chat.usageLimit.continuesAt', 'Continues at {{time}}', { time: clock })
          : meta)
      }
      onPress={hasSheet ? showSheet : undefined}
      onLongPress={hasSheet ? onLongPress : undefined}
      fontScale={fontScale}
    />
  )
  return (
    <View role="group" aria-label={title} accessibilityLiveRegion="polite">
      <MobileNativeChatLongPressContent onLongPress={onLongPress} style={undefined}>
        <MobileNativeChatCard
          icon={mark(CHAT_CARD_ICON)}
          title={title}
          text={refused ?? meta}
          later={{ label: title, icon: mark(NOTIFICATION_MARK) }}
          onOpen={hasSheet ? showSheet : undefined}
          actions={[
            continueNow
              ? { label: t('common.continue', 'Continue'), onPress: continueNow }
              : auto !== null &&
                !autoOn && {
                  label: clock
                    ? t('chat.usageLimit.continueAt', 'Continue at {{time}}', { time: clock })
                    : t('chat.usageLimit.continueOnReset', 'Continue when it resets'),
                  pending: auto.autoContinuePending !== null,
                  disabled: !settable,
                  onPress: () => flip(true)
                },
            switchAccount && {
              label: t('chat.usageLimit.switchAccount', 'Switch account'),
              onPress: switchAccount
            }
          ]}
          // Nothing to press: it goes on by itself, or there is no way round it here.
          settled={waits ? null : line}
          fontScale={fontScale}
        />
      </MobileNativeChatLongPressContent>
      {hasSheet || shownSheet ? (
        <MobileNativeChatDetailsSheet
          sheet={sheet}
          title={title}
          subtitle={refused ?? meta ?? undefined}
        >
          {auto || switchAccount ? (
            <MobileNativeChatSheetGroups>
              <ListGroup>
                {auto ? (
                  <ListRow
                    title={
                      clock && waiting
                        ? t('chat.usageLimit.continueAt', 'Continue at {{time}}', { time: clock })
                        : t('chat.usageLimit.autoContinue', 'Auto-continue')
                    }
                    accessory={
                      <MobileSwitch
                        value={autoOn}
                        onValueChange={flip}
                        disabled={!settable}
                        accessibilityLabel={t('chat.usageLimit.autoContinue', 'Auto-continue')}
                      />
                    }
                  />
                ) : null}
                {switchAccount ? (
                  <ListRow
                    title={t('chat.usageLimit.switchAccount', 'Switch account')}
                    navigates
                    onPress={() => sheet.close(switchAccount)}
                  />
                ) : null}
              </ListGroup>
            </MobileNativeChatSheetGroups>
          ) : null}
          {hasDetails ? <View style={styles.details}>{details}</View> : null}
        </MobileNativeChatDetailsSheet>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  details: { paddingTop: spacing.sm }
}))
