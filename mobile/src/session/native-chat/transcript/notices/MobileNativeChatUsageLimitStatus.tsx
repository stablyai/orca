import { useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ArrowLeftRight, ChevronRight, Gauge, Play } from 'lucide-react-native'
import { readWholeAgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { ListRow } from '../../../../components/list/ListRow'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { mobileNativeChatToneTile } from '../kit/MobileNativeChatStatusCard'
import {
  CHAT_CARD_GAP,
  CHAT_CARD_INSET,
  CHAT_CARD_SLOT,
  chatCardEdge
} from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatNoticePill } from './MobileNativeChatNoticePill'
import { chatMetaType, chatRowType } from '../messages/mobile-native-chat-message-styles'
import {
  nativeChatUsageLimitClock,
  nativeChatUsageLimitMeta,
  nativeChatUsageLimitTitle
} from './native-chat-usage-limit-copy'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'

/** True from the reset on; re-renders once when it passes. */
function useResetPassed(resetsAt: number | undefined): boolean {
  const subscribe = useCallback(
    (passed: () => void) => {
      const wait = resetsAt === undefined ? 0 : resetsAt - Date.now()
      if (wait <= 0) {
        return () => {}
      }
      const timer = setTimeout(passed, Math.min(wait, 2_147_483_647))
      return () => clearTimeout(timer)
    },
    [resetsAt]
  )
  const read = () => resetsAt !== undefined && Date.now() >= resetsAt
  return useSyncExternalStore(subscribe, read, read)
}

/**
 * A usage stop is a pause, not an error: a card naming the limit and its reset, with the host's
 * automatic continue as a switch while it waits, and Continue once the reset passed.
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
  const [open, setOpen] = useMobileNativeChatDisclosure(undefined, false)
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
  // Continue applies at the cut's own reset, or earlier once the host says the chat moved accounts;
  // a move onto an account itself out of quota waits for that account, even past this reset.
  const movedOutOfQuota = actions?.limitedAccount !== undefined
  const resetPassed = useResetPassed(
    resetsAt !== undefined && actions?.continueAt !== undefined
      ? movedOutOfQuota
        ? actions.continueAt
        : Math.min(resetsAt, actions.continueAt)
      : resetsAt
  )
  // The card names the reset Orca waits for.
  const shownAt =
    actions?.autoContinue || movedOutOfQuota ? (actions?.continueAt ?? resetsAt) : resetsAt
  const shownPassed = useResetPassed(shownAt)
  if (failure?.kind !== 'usageLimitReached') {
    return null
  }
  const title = nativeChatUsageLimitTitle(limit, t)
  const meta = nativeChatUsageLimitMeta(
    { at: shownAt, passed: shownPassed, limitedAccount: actions?.limitedAccount },
    t,
    locale
  )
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
          toast(failedText)
        } else {
          setFailed(true)
        }
      }
    })
  }
  const toggles = details !== undefined && details !== null && details !== false
  const label = [title, meta].filter(Boolean).join(', ')
  const tone = mobileNativeChatToneTile(colors, shownPassed ? 'neutral' : 'amber')
  const header = (
    <>
      <View style={[styles.tile, { backgroundColor: tone.tile }]}>
        <Gauge size={16} color={tone.ink} strokeWidth={2.2} />
      </View>
      <Text style={[styles.title, chatRowType(fontScale)]} numberOfLines={1}>
        {title}
      </Text>
      {meta ? (
        <Text style={[styles.meta, chatMetaType(fontScale)]} numberOfLines={1}>
          {meta}
        </Text>
      ) : null}
      {toggles ? (
        <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={90}>
          <ChevronRight size={15} color={colors.textMuted} strokeWidth={2.2} />
        </DisclosureChevron>
      ) : null}
    </>
  )
  return (
    <View style={styles.card} role="group" aria-label={title}>
      {toggles || onLongPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={toggles ? { expanded: open } : undefined}
          accessibilityLiveRegion="polite"
          onPress={toggles ? () => setOpen(!open) : undefined}
          onLongPress={onLongPress}
          style={({ pressed }) => [styles.header, pressed && styles.pressed]}
        >
          {header}
        </Pressable>
      ) : (
        <View
          accessible
          accessibilityLabel={label}
          accessibilityLiveRegion="polite"
          style={styles.header}
        >
          {header}
        </View>
      )}
      {toggles && open ? <View style={styles.details}>{details}</View> : null}
      {auto ? (
        <View style={styles.row}>
          <ListRow
            title={t('chat.usageLimit.autoContinue', 'Auto-continue')}
            compactText
            accessory={
              <MobileSwitch
                value={autoOn}
                onValueChange={flip}
                disabled={setAuto === null || auto.autoContinuePending !== null}
                accessibilityLabel={
                  shownAt === undefined || !waiting
                    ? t('chat.usageLimit.autoContinue', 'Auto-continue')
                    : t('chat.usageLimit.autoContinueAt', 'Auto-continue at {{time}}', {
                        time: nativeChatUsageLimitClock(shownAt, locale)
                      })
                }
              />
            }
          />
        </View>
      ) : null}
      {auto && failed && !toast ? <Text style={styles.failed}>{failedText}</Text> : null}
      {switchAccount && waiting ? (
        <View style={styles.row}>
          <ListRow
            title={t('chat.usageLimit.switchAccount', 'Switch account')}
            compactText
            navigates
            onPress={switchAccount}
          />
        </View>
      ) : null}
      {continueNow || (!waiting && switchAccount) ? (
        <View style={[styles.pills, (auto || waiting) && styles.pillsAfterRows]}>
          {continueNow ? (
            <MobileNativeChatNoticePill
              label={t('common.continue', 'Continue')}
              Icon={Play}
              primary
              onPress={continueNow}
            />
          ) : null}
          {switchAccount && !waiting ? (
            <MobileNativeChatNoticePill
              label={t('chat.usageLimit.switchAccount', 'Switch account')}
              Icon={ArrowLeftRight}
              onPress={switchAccount}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: { ...chatCardEdge(colors), overflow: 'hidden' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: CHAT_CARD_GAP,
    padding: CHAT_CARD_INSET
  },
  tile: {
    width: CHAT_CARD_SLOT,
    height: CHAT_CARD_SLOT,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pressed: { backgroundColor: colors.translucentFill },
  // The title keeps its words; a long account name in the time cuts first.
  title: {
    flexShrink: 0,
    color: colors.textPrimary,
    fontWeight: '500'
  },
  meta: {
    flex: 1,
    textAlign: 'right',
    color: colors.textMuted
  },
  failed: {
    color: colors.textMuted,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md
  },
  details: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md
  },
  row: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator
  },
  pillsAfterRows: {
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator
  },
  pills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md
  }
}))
