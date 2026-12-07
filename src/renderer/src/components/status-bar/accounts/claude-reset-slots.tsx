import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  CodexResetActionButton,
  CodexResetConfirmation,
  CodexResetCredits
} from './CodexResetCredits'
import * as copy from './claude-reset-copy'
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
  const eligible = !a.disabled && !a.isWsl && !a.needsSignIn
  const reset = useClaudeResetAction(
    a.claude,
    a.hostEnvironmentId,
    a.hostSnapshot,
    a.menuOpen ||
      (a.asSubmenu &&
        a.claude !== null &&
        canOfferReset(a.claude, {
          canRedeemReset: eligible && (a.claude.rateLimitResetCredits?.availableCount ?? 0) > 0
        })),
    eligible
  )
  if (a.disabled || !a.claude) {
    return { rowAction: null, dialog: undefined, panelFooter: undefined }
  }
  const count = reset.resetCreditCount
  const tooltip =
    count !== null
      ? copy.formatClaudeResetTooltip(reset.offers, count, reset.resetFailed, t)
      : undefined
  const rowAction =
    count !== null &&
    (reset.isRedeemingReset ||
      canOfferReset(a.claude, { canRedeemReset: reset.canRedeemReset })) ? (
      <CodexResetActionButton
        resetCreditCount={count}
        isRedeemingReset={reset.isRedeemingReset}
        resetFailed={reset.resetFailed}
        disabled={reset.resetBlocked}
        onReset={reset.handleResetMenuSelect}
        tooltip={tooltip}
        stopRowEvents
      />
    ) : null
  const dialog = reset.selectedOffer ? (
    <CodexResetConfirmation
      open={reset.resetConfirmOpen}
      onOpenChange={reset.setResetConfirmOpen}
      skipFutureResetConfirm={reset.skipFutureResetConfirm}
      onSkipChange={reset.setSkipFutureResetConfirm}
      isRedeemingReset={reset.isRedeemingReset}
      onConfirm={reset.handleConfirmReset}
      title={t('auto.components.status.bar.StatusBar.resetClaudeLimitTitle', 'Reset Claude limit?')}
      description={copy.formatClaudeResetConfirmDescription(
        reset.selectedOffer,
        reset.offers.length === 1,
        t,
        a.hostLabel ? a.resolveHostAccountLabel(reset.confirmedAccountId) : a.activeAccountLabel,
        a.hostLabel
      )}
      options={
        reset.offers.length > 1
          ? reset.offers.map((o) => ({
              value: o.kind,
              label: copy.claudeResetKindTitle(o.kind, t),
              detail: copy.formatClaudeResetOptionDetail(o, intlLocale, t)
            }))
          : undefined
      }
      selectedOption={reset.selectedOffer.kind}
      onOptionChange={(v) => {
        const picked = reset.offers.find((o) => o.kind === v)
        if (picked) {
          reset.setSelectedKind(picked.kind)
        }
      }}
      showSkipConfirm={reset.offers.length === 1}
    />
  ) : undefined
  const panelFooter =
    !a.needsSignIn && count !== null && count > 0 ? (
      <CodexResetCredits
        unsupportedRuntime={a.isWsl ? 'wsl' : undefined}
        resetCreditCount={count}
        resetCreditExpiry={reset.resetCreditExpiry}
        availableLabel={copy.formatClaudeResetAvailableLabel(count, t)}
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
