import React from 'react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { CodexResetActionButton, CodexResetConfirmation } from '../accounts/CodexResetCredits'
import { useCodexResetAction } from '../accounts/use-codex-reset-action'
import { canOfferReset } from './usage-row-actions'

/** The Codex reset of one machine; key it by that machine, so a pending reset never crosses to another. */
export function UsageDetailsCodexReset({
  codex,
  environmentId,
  hostSnapshot,
  enabled,
  hostLabel,
  accountLabel
}: {
  codex: ProviderRateLimits
  environmentId: string | null
  hostSnapshot: ProviderAccountsSnapshot | null
  enabled: boolean
  hostLabel?: string
  /** The name of the account a confirmation spends for, by its id on a remote machine. */
  accountLabel: (hostAccountId: string | null) => string | undefined
}): React.JSX.Element {
  const reset = useCodexResetAction(codex, environmentId, hostSnapshot, true, enabled)
  const offered =
    reset.resetCreditCount !== null &&
    (reset.isRedeemingReset ||
      canOfferReset(codex, { canRedeemReset: reset.canRedeemReset, isSelectedAccount: true }))
  return (
    <>
      {offered && reset.resetCreditCount !== null ? (
        <CodexResetActionButton
          resetCreditCount={reset.resetCreditCount}
          isRedeemingReset={reset.isRedeemingReset}
          resetFailed={reset.resetFailed}
          disabled={reset.resetBlocked}
          onReset={reset.handleResetMenuSelect}
          stopRowEvents
        />
      ) : null}
      <CodexResetConfirmation
        open={reset.resetConfirmOpen}
        onOpenChange={reset.setResetConfirmOpen}
        skipFutureResetConfirm={reset.skipFutureResetConfirm}
        onSkipChange={reset.setSkipFutureResetConfirm}
        isRedeemingReset={reset.isRedeemingReset}
        onConfirm={reset.handleConfirmReset}
        accountLabel={accountLabel(reset.confirmedResetAccountId)}
        hostLabel={hostLabel}
      />
    </>
  )
}
