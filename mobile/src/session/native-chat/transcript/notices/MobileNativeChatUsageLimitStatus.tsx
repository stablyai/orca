import { useContext, useMemo, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Gauge } from 'lucide-react-native'
import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { NativeChatMessage, NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetGroups,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { mobileNativeChatToneInk } from '../kit/MobileNativeChatStatusCard'
import {
  nativeChatUsageLimitClock,
  nativeChatUsageLimitMeta,
  nativeChatUsageLimitReached,
  nativeChatUsageLimitText
} from './native-chat-usage-limit-copy'
import {
  useUsageLimitTimePassed,
  type MobileNativeChatUsageLimit
} from '../../status/use-mobile-native-chat-usage-limit'
import {
  MobileNativeChatStateCard,
  MobileNativeChatStateCardTakenContext,
  MobileNativeChatStateDockContext
} from '../../status/MobileNativeChatStateCard'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { failToast } from '../../../../components/feedback/fail-toast'
import { triggerError } from '../../../../platform/haptics/haptics'

/** Which times the card names and acts on; only the current limit's card has `actions`. */
function useLimitTimes(actions: MobileNativeChatUsageLimit | null, resetsAt: number | undefined) {
  const live = actions !== null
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
  const switchPassed = useUsageLimitTimePassed(actions?.switchAt, live)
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

/** What a usage stop can offer now; `waits` while going on is up to the person and no other state has
 *  the card above the message box, which would leave the limit said nowhere. */
function useLimitOffer(notice: NativeChatTextBlock | null) {
  const { usageLimit, openAccounts, openAntigravityAccounts } = useContext(
    MobileNativeChatNoticeContext
  )
  const cardTaken = useContext(MobileNativeChatStateCardTakenContext)
  const failure = readWholeAgentSessionFailureFact(notice?.failure)
  const limit = failure?.kind === 'usageLimitReached' ? failure.usageLimit : undefined
  const actions =
    failure?.kind === 'usageLimitReached' &&
    notice?.usageLimitTurnItemId !== undefined &&
    usageLimit?.turnItemId === notice.usageLimitTurnItemId
      ? usageLimit
      : null
  const times = useLimitTimes(actions, limit?.resetsAt)
  // The limit shows at once; its actions wait for the host's answer for this cut, then draw together.
  const answered = actions?.canSwitchAccount !== undefined ? actions : null
  const switchAccount = answered?.antigravityAccounts
    ? (openAntigravityAccounts ?? null)
    : answered?.canSwitchAccount
      ? (openAccounts ?? null)
      : null
  // The card waits until the reset it names; Continue may apply sooner, at the cut's own reset.
  const waiting = !times.shownPassed
  const continueNow = answered !== null && times.resetPassed ? answered.continueNow : null
  // Past the reset the host may still queue the send for minutes; it can be stopped until it goes.
  const auto =
    answered?.autoContinue && (waiting || answered.autoContinue === 'scheduled') ? answered : null
  const autoOn = auto ? (auto.autoContinuePending ?? auto.autoContinue === 'scheduled') : false
  const continuesItself = autoOn && continueNow === null
  const waits =
    !cardTaken &&
    !continuesItself &&
    (auto !== null || switchAccount !== null || continueNow !== null)
  return {
    ...times,
    failure,
    limit,
    actions,
    switchAccount,
    waiting,
    continueNow,
    auto,
    autoOn,
    continuesItself,
    waits
  }
}

/** The stop that waits on the person, which the card above the message box says instead of its row. */
export function useMobileNativeChatOfferedLimitRow(
  messages: readonly NativeChatMessage[]
): NativeChatMessage | null {
  const turnItemId = useContext(MobileNativeChatNoticeContext).usageLimit?.turnItemId
  const row = useMemo(
    () =>
      turnItemId === undefined
        ? undefined
        : messages.findLast((message) => limitBlock(message)?.usageLimitTurnItemId === turnItemId),
    [messages, turnItemId]
  )
  const { waits } = useLimitOffer(row ? limitBlock(row) : null)
  return row && waits ? row : null
}

function limitBlock(message: NativeChatMessage): NativeChatTextBlock | null {
  const [block] = message.blocks
  return block?.type === 'text' ? block : null
}

/**
 * A usage stop is a pause, not an error: one line while it will go on by itself, and the card above
 * the message box while going on is up to you. The host's automatic continue is a switch behind either.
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
  const { toast, agentName } = useContext(MobileNativeChatNoticeContext)
  const docked = useContext(MobileNativeChatStateDockContext) !== null
  const sheet = useMobileNativeChatDetailsSheet()
  // Kept once shown: Switch account opens as it slides away, by when the limit may offer nothing.
  const [shownSheet, setShownSheet] = useState(false)
  // Views without a toast (a shared agent's chat) say a refused change on the card instead.
  const [failed, setFailed] = useState(false)
  const {
    failure,
    limit,
    actions,
    shownAt,
    shownPassed,
    switchAt,
    movedFree,
    switchAccount,
    waiting,
    continueNow,
    auto,
    autoOn,
    continuesItself,
    waits
  } = useLimitOffer(notice)
  const said = waits && !docked
  // Its details stay open when turning the switch off is what moves it above the message box.
  if (failure?.kind !== 'usageLimitReached' || (said && !shownSheet)) {
    return null
  }
  const title = nativeChatUsageLimitReached(limit, t)
  const meta = movedFree
    ? null
    : nativeChatUsageLimitMeta(
        { at: shownAt, passed: shownPassed, limitedAccount: actions?.limitedAccount },
        t,
        locale
      )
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
  const settable = auto !== null && setAuto !== null && auto.autoContinuePending === null
  // Its row keeps what the card would offer while another state has the card.
  const continueHere = docked ? null : continueNow
  const hasSheet =
    hasDetails || auto !== null || continueHere !== null || (!docked && switchAccount !== null)
  const showSheet = () => {
    setShownSheet(true)
    sheet.show()
  }
  const refused = failed && !toast ? failedText : null
  return (
    <View role="group" aria-label={title} accessibilityLiveRegion={docked ? 'none' : 'polite'}>
      {docked ? (
        <MobileNativeChatStateCard
          icon={Gauge}
          text={
            refused ??
            [
              nativeChatUsageLimitText(limit, agentName, t),
              meta && t('chat.stateCard.sentence', '{{text}}. ', { text: meta }).trim()
            ]
              .filter(Boolean)
              .join(' ')
          }
          onOpen={hasSheet ? showSheet : undefined}
          actions={[
            continueNow
              ? { label: t('common.continue', 'Continue'), onPress: continueNow }
              : auto !== null &&
                !autoOn && {
                  label: clock
                    ? t('chat.usageLimit.continueAt', 'Continue at {{time}}', { time: clock })
                    : t('chat.usageLimit.continueOnReset', 'Continue when it resets'),
                  disabled: !settable,
                  onPress: () => flip(true)
                },
            switchAccount && {
              label: t('chat.usageLimit.switchAccount', 'Switch account'),
              onPress: switchAccount
            }
          ]}
        />
      ) : said ? null : (
        <MobileNativeChatNotificationRow
          leading={<Gauge size={NOTIFICATION_MARK} color={ink} strokeWidth={2} />}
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
      )}
      {hasSheet || shownSheet ? (
        <MobileNativeChatDetailsSheet
          sheet={sheet}
          title={title}
          subtitle={refused ?? meta ?? undefined}
        >
          {continueHere || auto || switchAccount ? (
            <MobileNativeChatSheetGroups>
              <ListGroup>
                {continueHere ? (
                  <ListRow
                    title={t('common.continue', 'Continue')}
                    onPress={() => sheet.close(continueHere)}
                  />
                ) : null}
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
