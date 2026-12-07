import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ClaudeResetGrantKind } from '../../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  CodexResetActionButton,
  CodexResetConfirmation,
  CodexResetCredits
} from './CodexResetCredits'
import {
  claudeResetKindTitle,
  formatClaudeResetAvailableLabel,
  formatClaudeResetConfirmDescription,
  formatClaudeResetOptionDetail,
  formatClaudeResetTooltip
} from './claude-reset-copy'
import { useClaudeResetAction } from './use-claude-reset-action'
import { canOfferReset } from '../usage/usage-row-actions'

export type ClaudeResetSlotsArgs = {
  claude: ProviderRateLimits | null
  hostEnvironmentId: string | null
  hostSnapshot: ProviderAccountsSnapshot | null
  hostLabel?: string
  menuOpen: boolean
  asSubmenu: boolean
  disabled: boolean
  isWsl: boolean
  needsSignIn: boolean
  activeAccountLabel?: string
  resolveHostAccountLabel: (accountId: string | null) => string | undefined
}

export function useClaudeResetSlots(a: ClaudeResetSlotsArgs) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const isHostResetEligible = !a.disabled && !a.isWsl && !a.needsSignIn
  const mayOfferRowReset =
    a.asSubmenu &&
    a.claude !== null &&
    canOfferReset(a.claude, {
      canRedeemReset:
        isHostResetEligible && (a.claude.rateLimitResetCredits?.availableCount ?? 0) > 0
    })
  const reset = useClaudeResetAction(
    a.claude,
    a.hostEnvironmentId,
    a.hostSnapshot,
    a.menuOpen || mayOfferRowReset,
    isHostResetEligible
  )
  if (a.disabled || !a.claude) {
    return { rowAction: null, dialog: undefined, panelFooter: undefined }
  }
  const tooltip =
    reset.resetCreditCount !== null
      ? formatClaudeResetTooltip(reset.offers, reset.resetCreditCount, reset.resetFailed, t)
      : undefined
  const rowAction =
    reset.resetCreditCount !== null &&
    (reset.isRedeemingReset ||
      canOfferReset(a.claude, { canRedeemReset: reset.canRedeemReset })) ? (
      <CodexResetActionButton
        resetCreditCount={reset.resetCreditCount}
        isRedeemingReset={reset.isRedeemingReset}
        resetFailed={reset.resetFailed}
        disabled={reset.resetBlocked}
        onReset={reset.handleResetMenuSelect}
        tooltip={tooltip}
        stopRowEvents
      />
    ) : null
  const confirmAccountLabel = a.hostLabel
    ? a.resolveHostAccountLabel(reset.confirmedAccountId)
    : a.activeAccountLabel
  const confirmOptions =
    reset.offers.length > 1
      ? reset.offers.map((offer) => ({
          value: offer.kind,
          label: claudeResetKindTitle(offer.kind, t),
          detail: formatClaudeResetOptionDetail(offer, intlLocale, t)
        }))
      : undefined
  const dialog = reset.selectedOffer ? (
    <CodexResetConfirmation
      open={reset.resetConfirmOpen}
      onOpenChange={reset.setResetConfirmOpen}
      skipFutureResetConfirm={reset.skipFutureResetConfirm}
      onSkipChange={reset.setSkipFutureResetConfirm}
      isRedeemingReset={reset.isRedeemingReset}
      onConfirm={reset.handleConfirmReset}
      title={t('auto.components.status.bar.StatusBar.resetClaudeLimitTitle', 'Reset Claude limit?')}
      description={formatClaudeResetConfirmDescription(
        reset.selectedOffer,
        reset.offers.length === 1,
        t,
        confirmAccountLabel,
        a.hostLabel
      )}
      options={confirmOptions}
      selectedOption={reset.selectedOffer.kind}
      onOptionChange={(value) => {
        const picked = reset.offers.find((o) => o.kind === value)
        if (picked) {
          reset.setSelectedKind(picked.kind satisfies ClaudeResetGrantKind)
        }
      }}
      showSkipConfirm={reset.offers.length === 1}
    />
  ) : undefined
  const panelFooter =
    !a.needsSignIn && reset.resetCreditCount !== null && reset.resetCreditCount > 0 ? (
      <CodexResetCredits
        unsupportedRuntime={a.isWsl ? 'wsl' : undefined}
        resetCreditCount={reset.resetCreditCount}
        resetCreditExpiry={reset.resetCreditExpiry}
        availableLabel={formatClaudeResetAvailableLabel(reset.resetCreditCount, t)}
        actionTooltip={tooltip}
        canRedeemReset={reset.canRedeemReset || reset.isRedeemingReset}
        isRedeemingReset={reset.isRedeemingReset}
        resetFailed={reset.resetFailed}
        disabled={reset.resetBlocked}
        onReset={reset.handleResetMenuSelect}
        renderAction={(action) => (
          <DropdownMenuItem
            asChild
            disabled={reset.isRedeemingReset}
            onSelect={(e) => e.preventDefault()}
          >
            {action}
          </DropdownMenuItem>
        )}
      />
    ) : undefined
  return { rowAction, dialog, panelFooter }
}
