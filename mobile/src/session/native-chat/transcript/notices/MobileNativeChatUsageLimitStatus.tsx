import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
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
import { MobileNativeChatStateContext } from '../../status/mobile-native-chat-state'
import { mobileNativeChatStateSentence } from '../../status/mobile-native-chat-state-sentence'
import {
  MobileNativeChatDockedContext,
  MobileNativeChatStateCard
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

/** What a usage stop can offer now; `waits` while going on is up to the person. */
function useLimitOffer(notice: NativeChatTextBlock | null) {
  const { usageLimit, openAccounts, openAntigravityAccounts, openHandoff } = useContext(
    MobileNativeChatNoticeContext
  )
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
  const handOff = answered !== null && waiting ? (openHandoff ?? null) : null
  const continueNow = answered !== null && times.resetPassed ? answered.continueNow : null
  // Past the reset the host may still queue the send for minutes; it can be stopped until it goes.
  const auto =
    answered?.autoContinue && (waiting || answered.autoContinue === 'scheduled') ? answered : null
  const autoOn = auto ? (auto.autoContinuePending ?? auto.autoContinue === 'scheduled') : false
  const continuesItself = autoOn && continueNow === null
  const waits =
    !continuesItself &&
    (auto !== null || switchAccount !== null || handOff !== null || continueNow !== null)
  return {
    ...times,
    failure,
    limit,
    actions,
    switchAccount,
    handOff,
    waiting,
    continueNow,
    auto,
    autoOn,
    continuesItself,
    waits
  }
}

/** The stop that waits on the person, for the card above the message box. */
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

/** A stop's words and its automatic-continue switch, the same wherever it is drawn. */
function useLimit(notice: NativeChatTextBlock) {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { toast } = useContext(MobileNativeChatNoticeContext)
  const shared = useContext(LimitDetailsContext)
  const offer = useLimitOffer(notice)
  const { limit, actions, shownAt, shownPassed, switchAt, movedFree, auto, autoOn } = offer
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
    shared?.setFailed(null)
    void setAuto?.(on).then((ok) => {
      if (!ok) {
        if (toast) {
          failToast(toast, failedText)
        } else {
          triggerError()
          shared?.setFailed(notice.usageLimitTurnItemId ?? null)
        }
      }
    })
  }
  const clockAt = autoOn ? (switchAt ?? shownAt) : shownAt
  return {
    ...offer,
    title: nativeChatUsageLimitReached(limit, t),
    meta,
    clock: clockAt === undefined ? null : nativeChatUsageLimitClock(clockAt, locale),
    settable: auto !== null && setAuto !== null && auto.autoContinuePending === null,
    flip,
    // Views without a toast (a shared agent's chat) say a refused change in the card instead.
    refused: shared?.failed && shared.failed === notice.usageLimitTurnItemId ? failedText : null
  }
}

type LimitDetails = { notice: NativeChatTextBlock; details?: ReactNode }

const LimitDetailsContext = createContext<{
  open: (limit: LimitDetails) => void
  /** The stop whose change was refused. */
  failed: string | null
  setFailed: (turnItemId: string | null) => void
} | null>(null)

/** Holds a limit's open details and its refused change, which outlive the card and the row it moves between. */
export function MobileNativeChatUsageLimitDetails({
  children
}: {
  children: ReactNode
}): React.JSX.Element {
  const sheet = useMobileNativeChatDetailsSheet()
  const [opened, setOpened] = useState<LimitDetails | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const { show } = sheet
  const shared = useMemo(
    () => ({
      open: (limit: LimitDetails) => {
        setOpened(limit)
        show()
      },
      failed,
      setFailed
    }),
    [failed, show]
  )
  return (
    <LimitDetailsContext value={shared}>
      {children}
      {opened ? <UsageLimitSheet {...opened} sheet={sheet} /> : null}
    </LimitDetailsContext>
  )
}

function UsageLimitSheet({
  notice,
  details,
  sheet
}: LimitDetails & {
  sheet: ReturnType<typeof useMobileNativeChatDetailsSheet>
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const limit = useLimit(notice)
  const { auto, clock, continueNow, switchAccount, handOff } = limit
  return (
    <MobileNativeChatDetailsSheet
      sheet={sheet}
      title={limit.title}
      subtitle={limit.refused ?? limit.meta ?? undefined}
    >
      {continueNow || auto || switchAccount || handOff ? (
        <MobileNativeChatSheetGroups>
          <ListGroup>
            {continueNow ? (
              <ListRow
                title={t('common.continue', 'Continue')}
                onPress={() => sheet.close(continueNow)}
              />
            ) : null}
            {auto ? (
              <ListRow
                title={
                  clock && limit.waiting
                    ? t('chat.usageLimit.continueAt', 'Continue at {{time}}', { time: clock })
                    : t('chat.usageLimit.autoContinue', 'Auto-continue')
                }
                accessory={
                  <MobileSwitch
                    value={limit.autoOn}
                    onValueChange={limit.flip}
                    disabled={!limit.settable}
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
            {handOff ? (
              <ListRow
                title={t('agentHistory.handoff.title', 'Hand off to agent')}
                navigates
                onPress={() => sheet.close(handOff)}
              />
            ) : null}
          </ListGroup>
        </MobileNativeChatSheetGroups>
      ) : null}
      {details ? <View style={styles.details}>{details}</View> : null}
    </MobileNativeChatDetailsSheet>
  )
}

/**
 * A usage stop is a pause, not an error: one line while it will go on by itself, and the card above
 * the message box while going on is up to you. The host's automatic continue is a switch behind either.
 */
export function MobileNativeChatUsageLimitCard(props: UsageLimitProps): React.JSX.Element | null {
  return useContext(LimitDetailsContext) ? (
    <UsageLimit {...props} />
  ) : (
    <MobileNativeChatUsageLimitDetails>
      <UsageLimit {...props} />
    </MobileNativeChatUsageLimitDetails>
  )
}

type UsageLimitProps = LimitDetails & { fontScale: number; onLongPress?: () => void }

function UsageLimit({
  notice,
  details,
  fontScale,
  onLongPress
}: UsageLimitProps): React.JSX.Element | null {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { agentName } = useContext(MobileNativeChatNoticeContext)
  const docked = useContext(MobileNativeChatDockedContext)
  const state = useContext(MobileNativeChatStateContext)
  const shared = useContext(LimitDetailsContext)
  const limit = useLimit(notice)
  const { auto, clock, continueNow, switchAccount, handOff, title, meta, refused } = limit
  // The card above the message box says it.
  const said = !docked && state === 'limit' && limit.actions !== null
  if (limit.failure?.kind !== 'usageLimitReached' || said) {
    return null
  }
  const showDetails =
    details || auto || continueNow || switchAccount || handOff
      ? () => shared?.open({ notice, details })
      : undefined
  return (
    <View role="group" aria-label={title} accessibilityLiveRegion={docked ? 'none' : 'polite'}>
      {docked ? (
        <MobileNativeChatStateCard
          icon={Gauge}
          text={
            refused ??
            [
              nativeChatUsageLimitText(limit.limit, agentName, t),
              meta && mobileNativeChatStateSentence(meta, t).trim()
            ]
              .filter(Boolean)
              .join(' ')
          }
          onOpen={showDetails}
          actions={[
            continueNow
              ? { label: t('common.continue', 'Continue'), onPress: continueNow }
              : auto !== null &&
                !limit.autoOn && {
                  label: clock
                    ? t('chat.usageLimit.continueAt', 'Continue at {{time}}', { time: clock })
                    : t('chat.usageLimit.continueOnReset', 'Continue when it resets'),
                  disabled: !limit.settable,
                  onPress: () => limit.flip(true)
                },
            switchAccount && {
              label: t('chat.usageLimit.switchAccount', 'Switch account'),
              onPress: switchAccount
            },
            handOff && {
              label: t('agentHistory.handoff.title', 'Hand off to agent'),
              onPress: handOff
            }
          ]}
        />
      ) : (
        <MobileNativeChatNotificationRow
          leading={
            <Gauge
              size={NOTIFICATION_MARK}
              color={mobileNativeChatToneInk(colors, limit.shownPassed ? 'neutral' : 'amber')}
              strokeWidth={2}
            />
          }
          title={title}
          preview={
            refused ??
            (limit.continuesItself && limit.waiting && clock
              ? t('chat.usageLimit.continuesAt', 'Continues at {{time}}', { time: clock })
              : meta)
          }
          onPress={showDetails}
          onLongPress={showDetails ? onLongPress : undefined}
          fontScale={fontScale}
        />
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  details: { paddingTop: spacing.sm }
}))
