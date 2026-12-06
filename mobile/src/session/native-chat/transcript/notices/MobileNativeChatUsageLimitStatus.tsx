import { useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowLeftRight, Gauge, Play } from 'lucide-react-native'
import { readWholeAgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { MobileNativeChatNoticePill } from './MobileNativeChatNoticePill'
import { zoomedText } from '../messages/mobile-native-chat-message-styles'
import { nativeChatUsageLimitStatusText } from './native-chat-usage-limit-copy'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { MobileNativeChatEventRow } from '../messages/MobileNativeChatEventRow'

/** A usage stop is a pause, not an error: one quiet line, its reset and actions under it. */
export function MobileNativeChatUsageLimitRow({
  notice,
  text,
  fontScale,
  onLongPress,
  details
}: {
  notice: NativeChatTextBlock
  text: string
  fontScale: number
  onLongPress?: () => void
  details: ReactNode
}): React.JSX.Element {
  const colors = useUiColors()
  return (
    <MobileNativeChatEventRow
      icon={<Icon icon={Gauge} size={16} color={colors.mutedForeground} />}
      label={text}
      fontScale={fontScale}
      onLongPress={onLongPress}
      wordsLines={0}
      subtitle={<MobileNativeChatUsageLimitStatus notice={notice} fontScale={fontScale} />}
      details={details}
    >
      {text}
    </MobileNativeChatEventRow>
  )
}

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

/** Under a usage-limit headline: the reset and Orca's plan on one line, then the actions. */
export function MobileNativeChatUsageLimitStatus({
  notice,
  fontScale
}: {
  notice: NativeChatTextBlock
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { usageLimit, openAccounts, openAntigravityAccounts } = useContext(
    MobileNativeChatNoticeContext
  )
  const failure = readWholeAgentSessionFailureFact(notice.failure)
  const resetsAt = failure?.kind === 'usageLimitReached' ? failure.usageLimit?.resetsAt : undefined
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
  // The line names the reset Orca waits for.
  const shownAt =
    actions?.autoContinue || movedOutOfQuota ? (actions?.continueAt ?? resetsAt) : resetsAt
  const shownPassed = useResetPassed(shownAt)
  if (failure?.kind !== 'usageLimitReached') {
    return null
  }
  // Draw the row's actions once, with the host's answer for this cut, rather than adding them late.
  if (actions && actions.canSwitchAccount === undefined) {
    return null
  }
  const status = nativeChatUsageLimitStatusText(
    { resetsAt: shownAt, resetPassed: shownPassed, autoContinue: actions?.autoContinue ?? null },
    t,
    locale
  )
  const switchAccount = actions?.antigravityAccounts
    ? (openAntigravityAccounts ?? null)
    : actions?.canSwitchAccount
      ? (openAccounts ?? null)
      : null
  const continueNow = actions && resetPassed ? actions.continueNow : null
  if (!status && !switchAccount && !continueNow) {
    return null
  }
  const meta = zoomedText('caption', fontScale)
  return (
    <View className="mt-1 gap-2">
      {status ? (
        <Text selectable={INLINE_TEXT_SELECTION} variant="caption" tone="muted" style={meta}>
          {status}
          {actions?.cancel ? (
            <>
              {' · '}
              <Span
                accessibilityRole="button"
                accessibilityState={{ disabled: actions.cancelling }}
                onPress={actions.cancelling ? undefined : actions.cancel}
                className={
                  actions.cancelling
                    ? 'text-faint-foreground underline'
                    : 'text-muted-foreground underline'
                }
              >
                {t('chat.usageLimit.autoContinueCancel', "Don't continue")}
              </Span>
            </>
          ) : null}
        </Text>
      ) : null}
      {actions?.cancelFailed ? (
        <Text variant="caption" tone="muted" style={meta}>
          {t(
            'chat.usageLimit.autoContinueCancelFailed',
            "Couldn't cancel automatic continuation. Try again."
          )}
        </Text>
      ) : null}
      {continueNow || switchAccount ? (
        <View className="flex-row flex-wrap gap-2">
          {continueNow ? (
            <MobileNativeChatNoticePill
              label={t('common.continue', 'Continue')}
              Icon={Play}
              onPress={continueNow}
            />
          ) : null}
          {switchAccount ? (
            <MobileNativeChatNoticePill
              label={t('chat.usageLimit.switchAccount', 'Switch Account')}
              Icon={ArrowLeftRight}
              onPress={switchAccount}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
