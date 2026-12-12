import type { ComponentProps } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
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
  inline?: boolean
  asSubmenu: boolean
  disabled: boolean
  isWsl: boolean
  needsSignIn: boolean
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
  const dialogProps = buildClaudeResetDialogProps(reset, {
    t,
    intlLocale,
    accountLabel: a.hostLabel
      ? a.resolveHostAccountLabel(reset.confirmedAccountId)
      : a.activeAccountLabel,
    hostLabel: a.hostLabel
  })
  const dialog = dialogProps ? <CodexResetConfirmation {...dialogProps} /> : undefined
  const panelFooter =
    !a.needsSignIn && count !== null && count > 0 ? (
      <CodexResetCredits
        unsupportedRuntime={a.isWsl ? 'wsl' : undefined}
        resetCreditCount={count}
        resetCreditExpiry={reset.resetCreditExpiry}
        availableLabel={a.isWsl ? undefined : copy.formatClaudeResetAvailableLabel(count, t)}
        actionTooltip={tooltip}
        canRedeemReset={
          reset.isRedeemingReset ||
          canOfferReset(a.claude, { canRedeemReset: reset.canRedeemReset })
        }
        isRedeemingReset={reset.isRedeemingReset}
        resetFailed={reset.resetFailed}
        disabled={reset.resetBlocked}
        onReset={reset.handleResetMenuSelect}
        renderAction={
          a.inline
            ? undefined
            : (action) => (
                <DropdownMenuItem
                  asChild
                  disabled={reset.isRedeemingReset}
                  onSelect={(e) => e.preventDefault()}
                >
                  {action}
                </DropdownMenuItem>
              )
        }
      />
    ) : undefined
  return { rowAction, dialog, panelFooter }
}
