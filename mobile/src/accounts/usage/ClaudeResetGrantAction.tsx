import type { ReactNode } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { RotateCcw } from 'lucide-react-native'
import type { ClaudeResetGrantKind } from '../../../../src/shared/agent-usage/rate-limits/claude-reset-grants'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { AccountsSnapshot } from '../accounts-snapshot'
import type { ClaudeResetGrantSummary } from './claude-reset-grant'
import {
  claudeResetKindTitle,
  formatClaudeResetConfirmMessage,
  formatClaudeResetOptionDetail
} from './claude-reset-grant-copy'
import {
  useClaudeResetGrantAction,
  type ClaudeResetConfirmation
} from './use-claude-reset-grant-action'

export function ClaudeResetGrantAction({
  summary,
  accountLabel,
  isWsl,
  canRedeem,
  busy,
  resetFailed,
  disabled,
  onPress
}: {
  summary: ClaudeResetGrantSummary
  accountLabel?: string | null
  isWsl: boolean
  canRedeem: boolean
  busy: boolean
  resetFailed: boolean
  disabled: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)

  const subtitle = resetFailed
    ? t(
        'components.claudeResetGrantAction.retryHint',
        "Reset didn't finish. Retry won't use a second reset"
      )
    : isWsl
      ? [summary.expiryLabel, t('components.claudeResetGrantAction.notInWslYet', 'Not in WSL yet')]
          .filter(Boolean)
          .join(' · ')
      : [summary.expiryLabel, accountLabel].filter(Boolean).join(' · ') ||
        t('components.claudeResetGrantAction.earnedReset', 'Earned Claude rate-limit reset')

  const showButton = canRedeem || busy

  return (
    <ListRow
      title={summary.availabilityLabel}
      subtitle={subtitle}
      accessory={
        showButton ? (
          <Pressable
            style={({ pressed }) => [
              styles.button,
              disabled && styles.buttonDisabled,
              pressed && !disabled && styles.buttonPressed
            ]}
            onPress={onPress}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={
              busy
                ? t(
                    'components.claudeResetGrantAction.resettingLabel',
                    'Resetting Claude rate limits'
                  )
                : resetFailed
                  ? t(
                      'components.claudeResetGrantAction.retryResetLabel',
                      'Retry Claude rate-limit reset'
                    )
                  : t(
                      'components.claudeResetGrantAction.useResetLabel',
                      'Use Claude rate-limit reset'
                    )
            }
            accessibilityHint={
              accountLabel
                ? t(
                    'components.claudeResetGrantAction.scopedHint',
                    'Uses one earned reset for {{account}}',
                    { account: accountLabel }
                  )
                : t(
                    'components.claudeResetGrantAction.activeAccountHint',
                    'Uses one earned reset for the active Claude account'
                  )
            }
            accessibilityState={{ busy, disabled }}
            hitSlop={8}
          >
            {busy ? (
              <ActivityIndicator size="small" color={colors.textPrimary} />
            ) : (
              <RotateCcw size={14} color={colors.textPrimary} />
            )}
            <Text style={styles.buttonText}>
              {busy
                ? t('components.codexResetCreditAction.resetting', 'Resetting…')
                : resetFailed
                  ? t('components.claudeResetGrantAction.retry', 'Retry')
                  : t('components.codexResetCreditAction.useReset', 'Use reset')}
            </Text>
          </Pressable>
        ) : undefined
      }
    />
  )
}

export function ClaudeResetGrantConfirmModal({
  confirmation,
  onSelectKind,
  onConfirm,
  onCancel
}: {
  confirmation: ClaudeResetConfirmation | null
  onSelectKind: (kind: ClaudeResetGrantKind) => void
  onConfirm: () => void
  onCancel: () => void
}) {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const styles = useThemedStyles(stylesSheet)

  const selectedOffer = confirmation
    ? (confirmation.offers.find((offer) => offer.kind === confirmation.selectedKind) ??
      confirmation.offers[0] ??
      null)
    : null

  const message =
    confirmation && selectedOffer
      ? formatClaudeResetConfirmMessage(
          selectedOffer,
          confirmation.offers.length === 1,
          confirmation.accountLabel,
          t
        )
      : undefined

  const details =
    confirmation && confirmation.offers.length > 1 ? (
      <View style={styles.options}>
        <ListGroup>
          {confirmation.offers.map((offer) => (
            <ListRow
              key={offer.kind}
              title={claudeResetKindTitle(offer.kind, t)}
              subtitle={formatClaudeResetOptionDetail(offer, locale, t)}
              selected={offer.kind === confirmation.selectedKind}
              onPress={() => onSelectKind(offer.kind)}
            />
          ))}
        </ListGroup>
      </View>
    ) : undefined

  return (
    <ConfirmModal
      visible={confirmation !== null}
      title={t('components.claudeResetGrantAction.confirmTitle', 'Reset Claude limit?')}
      message={message}
      details={details}
      confirmLabel={t('accounts.screen.useReset', 'Use reset')}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  )
}

export function useAccountsScreenClaudeReset(args: {
  client: RpcClient | null
  connected: boolean
  snapshot: AccountsSnapshot | null
  now: number
  accountMutationBusy: boolean
  onRefresh: () => Promise<void>
  onNotice: (notice: { title: string; message: string }) => void
}): { resetting: boolean; row: ReactNode; modal: ReactNode } {
  const state = useClaudeResetGrantAction(args)
  return {
    resetting: state.resetting,
    row: state.summary ? (
      <ClaudeResetGrantAction
        key="claude-reset"
        summary={state.summary}
        accountLabel={state.accountLabel}
        isWsl={state.isWsl}
        canRedeem={state.canRedeem}
        busy={state.resetting}
        resetFailed={state.resetFailed}
        disabled={state.resetting || args.accountMutationBusy || !args.connected}
        onPress={state.triggerReset}
      />
    ) : null,
    modal: (
      <ClaudeResetGrantConfirmModal
        confirmation={state.confirmation}
        onSelectKind={state.selectConfirmKind}
        onConfirm={state.acceptReset}
        onCancel={state.cancelReset}
      />
    )
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  button: {
    minHeight: 44,
    width: 104,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill
  },
  buttonPressed: {
    opacity: feedback.pressedOpacity
  },
  buttonDisabled: {
    opacity: feedback.disabledOpacity
  },
  buttonText: {
    ...type.buttonCompact,
    color: colors.textPrimary
  },
  options: {
    marginTop: spacing.md
  }
}))
