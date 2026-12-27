import type { ComponentProps } from 'react'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  CodexResetActionButton,
  CodexResetConfirmation,
  CodexResetCredits,
  formatResetCreditsAvailableLabel,
  formatResetCreditsDetail
} from './CodexResetCredits'
import * as copy from './claude-reset-copy'
import { useClaudeResetAction } from './use-claude-reset-action'
import { canOfferReset } from '../usage/usage-row-actions'
import { isOfferOfSlot } from './status-bar-runtime-targets'
import { useResetExpiryClock } from '../usage/useResetCountdownClock'
import { usageResetTimes } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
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
  /** The slot a reset is spent on. */
  activeAccountId: string | null
  activeAccountLabel?: string
  resolveHostAccountLabel: (accountId: string | null) => string | undefined
}
export function buildClaudeResetDialogProps(
  reset: ReturnType<typeof useClaudeResetAction>,
  args: {
    t: Translate
    intlLocale: string
    accountLabel?: string
    hostLabel?: string
    onConfirm?: () => void | Promise<void>
  }
): ComponentProps<typeof CodexResetConfirmation> | null {
  if (!reset.selectedOffer) {
    return null
  }
  const { t, intlLocale, accountLabel, hostLabel, onConfirm } = args
  return {
    open: reset.resetConfirmOpen,
    onOpenChange: reset.setResetConfirmOpen,
    skipFutureResetConfirm: reset.skipFutureResetConfirm,
    onSkipChange: reset.setSkipFutureResetConfirm,
    isRedeemingReset: reset.isRedeemingReset,
    onConfirm: onConfirm ?? reset.handleConfirmReset,
    title: t('auto.components.status.bar.StatusBar.resetClaudeLimitTitle', 'Reset Claude limit?'),
    description: copy.formatClaudeResetConfirmDescription(
      reset.selectedOffer,
      reset.offers.length === 1,
      t,
      accountLabel,
      hostLabel
    ),
    options:
      reset.offers.length > 1
        ? reset.offers.map((o) => ({
            value: o.kind,
            label: copy.claudeResetKindTitle(o.kind, t),
            detail: copy.formatClaudeResetOptionDetail(o, intlLocale, t)
          }))
        : undefined,
    selectedOption: reset.selectedOffer.kind,
    onOptionChange: (v) => {
      const picked = reset.offers.find((o) => o.kind === v)
      if (picked) {
        reset.setSelectedKind(picked.kind)
      }
    },
    showSkipConfirm: reset.offers.length === 1
  }
}

export function useClaudeResetSlots(a: ClaudeResetSlotsArgs) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const eligible =
    !a.disabled &&
    !a.isWsl &&
    !a.needsSignIn &&
    (!a.claude || isOfferOfSlot(a.claude, a.activeAccountId))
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
  const now = useResetExpiryClock(a.claude ? usageResetTimes(a.claude) : [])
  if (a.disabled || !a.claude) {
    return { rowAction: null, dialog: undefined, panelFooter: undefined, panelDetail: null }
  }
  const count = reset.resetCreditCount
  const tooltip =
    count !== null
      ? copy.formatClaudeResetTooltip(reset.offers, count, reset.resetFailed, t)
      : undefined
  const showResetButton =
    reset.isRedeemingReset || canOfferReset(a.claude, { canRedeemReset: reset.canRedeemReset, now })
  const rowAction =
    count !== null && showResetButton ? (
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
  const dialogProps = buildClaudeResetDialogProps(reset, {
    t,
    intlLocale,
    accountLabel: a.hostLabel
      ? a.resolveHostAccountLabel(reset.confirmedAccountId)
      : a.activeAccountLabel,
    hostLabel: a.hostLabel
  })
  const dialog = dialogProps ? <CodexResetConfirmation {...dialogProps} /> : undefined
  const available =
    a.needsSignIn || !count
      ? null
      : a.isWsl
        ? formatResetCreditsAvailableLabel(count, 'wsl', t)
        : copy.formatClaudeResetAvailableLabel(count, t)
  const panelFooter =
    available && count && showResetButton ? (
      <CodexResetCredits
        resetCreditCount={count}
        resetCreditExpiry={reset.resetCreditExpiry}
        availableLabel={available}
        actionTooltip={tooltip}
        canRedeemReset
        isRedeemingReset={reset.isRedeemingReset}
        resetFailed={reset.resetFailed}
        disabled={reset.resetBlocked}
        onReset={reset.handleResetMenuSelect}
        asMenuItem
      />
    ) : undefined
  // Why on hover too: a reset that cannot be used here shows nowhere else.
  const panelDetail = available && formatResetCreditsDetail(available, reset.resetCreditExpiry)
  return { rowAction, dialog, panelFooter, panelDetail }
}
