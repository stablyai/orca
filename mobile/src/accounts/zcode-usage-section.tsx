import { View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { AccountsSnapshot } from './accounts-snapshot'
import { getActiveProviderRateLimits, hasActiveProviderUsage } from './usage/usage-selectors'
import { ProviderUsageWindows } from './ProviderUsageWindows'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import {
  getZcodeResetCreditSummary,
  getZcodeWeeklyResetCreditSummary
} from '../components/zcode-reset-credit'
import { ResetCreditAction } from '../components/reset-credit-action'
import { useZcodeResetCreditAction } from '../components/use-zcode-reset-credit-action'
import { ConfirmModal } from '../components/sheets/ConfirmModal'

/**
 * The GLM Coding Plan's own usage plus its rate-limit reset action. Why not a renderProviderSection
 * call: zcode has no Orca-managed accounts to select, so the section owns its hook and confirm
 * dialog instead of the account-row machinery.
 */
export function ZcodeUsageSection({
  client,
  connected,
  snapshot,
  busyAccountId,
  now,
  onSnapshot,
  onNotice
}: {
  client: RpcClient | null
  connected: boolean
  snapshot: AccountsSnapshot | null
  busyAccountId: string | null
  now: number
  onSnapshot: (snapshot: AccountsSnapshot) => void
  onNotice: (notice: { title: string; message: string }) => void
}) {
  const t = useMobileTranslation()
  const activeUsage = snapshot ? getActiveProviderRateLimits(snapshot, 'zcode') : null
  const recovery = activeUsage?.zcodeResetRecovery
  const fiveHourRecovery = recovery?.pendingTypes.includes('FIVE_HOUR') ?? false
  const weekRecovery = recovery?.pendingTypes.includes('WEEK') ?? false
  const { supported, resetting, confirmReset, confirmation, acceptReset, cancelReset } =
    useZcodeResetCreditAction({
      client,
      connected,
      accountMutationBusy: busyAccountId !== null || (activeUsage?.status !== 'ok' && !recovery),
      confirmationScope:
        recovery?.confirmationScope ?? activeUsage?.rateLimitResetCredits?.confirmationScope,
      recoveryTypes: recovery?.pendingTypes,
      onSnapshot,
      onNotice
    })
  if (!snapshot || (!hasActiveProviderUsage(activeUsage) && !recovery)) {
    return null
  }
  const resetCard = getZcodeResetCreditSummary(
    activeUsage,
    now,
    `${t('common.retry', 'Retry')} — ${t('accounts.zcode.resetSubtitle', 'GLM Coding Plan rate-limit reset')}`
  )
  const weeklyResetCredit = getZcodeWeeklyResetCreditSummary(
    activeUsage,
    now,
    `${t('common.retry', 'Retry')} — ${t('accounts.zcode.weeklyResetSubtitle', 'GLM Coding Plan weekly rate-limit reset')}`
  )
  return (
    <>
      <View>
        <SectionHeader title={t('accounts.zcode.title', 'GLM Coding Plan')} />
        <ListGroup>
          <ListRow
            title={t('accounts.zcode.title', 'GLM Coding Plan')}
            detail={<ProviderUsageWindows limits={activeUsage} now={now} />}
          />
          {resetCard && supported && connected ? (
            <ResetCreditAction
              summary={resetCard}
              actionLabel={fiveHourRecovery ? t('common.retry', 'Retry') : undefined}
              subtitleFallback={t(
                'accounts.zcode.resetSubtitle',
                'GLM Coding Plan rate-limit reset'
              )}
              useA11yLabel={t('accounts.zcode.useReset', 'Use GLM rate-limit reset')}
              busyA11yLabel={t('accounts.zcode.resetting', 'Resetting GLM rate-limit reset')}
              hintFallback={
                fiveHourRecovery
                  ? t(
                      'components.zcodeResetCredit.recoveryMessage',
                      'The previous reset was not confirmed. Retry uses the saved attempt, so a lost reply cannot spend a second reset.'
                    )
                  : t(
                      'accounts.zcode.resetHint',
                      "Spends one rate-limit reset on this account's five-hour window"
                    )
              }
              busy={resetting}
              disabled={
                resetting ||
                busyAccountId !== null ||
                !connected ||
                (activeUsage?.status !== 'ok' && !fiveHourRecovery)
              }
              onPress={() => confirmReset('FIVE_HOUR')}
            />
          ) : null}
          {weeklyResetCredit && supported && connected ? (
            <ResetCreditAction
              summary={weeklyResetCredit}
              actionLabel={weekRecovery ? t('common.retry', 'Retry') : undefined}
              subtitleFallback={t(
                'accounts.zcode.weeklyResetSubtitle',
                'GLM Coding Plan weekly rate-limit reset'
              )}
              useA11yLabel={t('accounts.zcode.useWeeklyReset', 'Use GLM weekly rate-limit reset')}
              busyA11yLabel={t(
                'accounts.zcode.resettingWeekly',
                'Resetting GLM weekly rate-limit reset'
              )}
              hintFallback={
                weekRecovery
                  ? t(
                      'components.zcodeResetCredit.recoveryMessage',
                      'The previous reset was not confirmed. Retry uses the saved attempt, so a lost reply cannot spend a second reset.'
                    )
                  : t(
                      'accounts.zcode.weeklyResetHint',
                      "Spends one weekly rate-limit reset on this account's weekly window"
                    )
              }
              busy={resetting}
              disabled={
                resetting ||
                busyAccountId !== null ||
                !connected ||
                (activeUsage?.status !== 'ok' && !weekRecovery)
              }
              onPress={() => confirmReset('WEEK')}
            />
          ) : null}
        </ListGroup>
      </View>
      {confirmation !== null ? (
        <ConfirmModal
          visible
          title={confirmation.title}
          message={confirmation.message}
          confirmLabel={confirmation.confirmLabel ?? t('accounts.zcode.confirmReset', 'Use reset')}
          onConfirm={acceptReset}
          onCancel={cancelReset}
        />
      ) : null}
    </>
  )
}
