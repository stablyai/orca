import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  getClaudeResetOffers,
  isRetryableClaudeResetOutcome,
  type ClaudeResetGrantKind,
  type ClaudeResetOffer
} from '../../../../src/shared/agent-usage/rate-limits/claude-reset-grants'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import { CLAUDE_RESET_GRANT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/account-runtime-capabilities'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { useRuntimeCapability } from '../../transport/connection/use-runtime-capability'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { AccountsSnapshot, ProviderRateLimits } from '../accounts-snapshot'
import { getClaudeResetGrantOutcomeCopy } from './claude-reset-grant-copy'
import {
  getActiveClaudeAccountUsage,
  getActiveClaudeHostAccountId,
  getClaudeResetGrantSummary,
  isClaudeResetBlocked,
  requestClaudeResetGrant,
  resolveClaudeResetAttempt,
  type ClaudeResetGrantSummary,
  type PendingClaudeResetAttempt
} from './claude-reset-grant'

type ClaudeResetNotice = { title: string; message: string }

export type ClaudeResetConfirmation = {
  accountId: string | null
  accountLabel: string | null
  offers: readonly ClaudeResetOffer[]
  selectedKind: ClaudeResetGrantKind
}

function grantResetsLeft(limits: ProviderRateLimits | null, grantId: string): number | null {
  return limits?.claudeResetGrants?.grants.find((grant) => grant.id === grantId)?.resetsLeft ?? null
}

export function useClaudeResetGrantAction({
  client,
  connected,
  snapshot,
  now,
  accountMutationBusy,
  onRefresh,
  onNotice
}: {
  client: RpcClient | null
  connected: boolean
  snapshot: AccountsSnapshot | null
  now: number
  accountMutationBusy: boolean
  onRefresh: () => Promise<void>
  onNotice: (notice: ClaudeResetNotice) => void
}): {
  supported: boolean
  isWsl: boolean
  summary: ClaudeResetGrantSummary | null
  accountLabel: string | null
  canRedeem: boolean
  resetting: boolean
  resetFailed: boolean
  triggerReset: () => void
  confirmation: ClaudeResetConfirmation | null
  selectConfirmKind: (kind: ClaudeResetGrantKind) => void
  acceptReset: () => void
  cancelReset: () => void
} {
  const t = useMobileTranslation()
  const supported = useRuntimeCapability(client, connected, CLAUDE_RESET_GRANT_RUNTIME_CAPABILITY)
  const [resetting, setResetting] = useState(false)
  const [failedAttempt, setFailedAttempt] = useState<PendingClaudeResetAttempt | null>(null)
  const [confirming, setConfirming] = useState<ClaudeResetConfirmation | null>(null)
  const inFlightRef = useRef(false)
  const mountedRef = useRef(true)
  const failedAttemptRef = useRef<PendingClaudeResetAttempt | null>(null)

  const isWsl = snapshot?.rateLimits.claudeTarget.runtime === 'wsl'
  const activeAccountId = snapshot ? getActiveClaudeHostAccountId(snapshot) : null
  const activeAccount = useMemo(
    () =>
      activeAccountId !== null
        ? (snapshot?.claude.accounts.find((account) => account.id === activeAccountId) ?? null)
        : null,
    [activeAccountId, snapshot]
  )
  const limits = useMemo(
    () => (snapshot ? getActiveClaudeAccountUsage(snapshot) : null),
    [snapshot]
  )
  const summary = useMemo(() => getClaudeResetGrantSummary(limits, now, t), [limits, now, t])
  const offers = useMemo(() => (limits ? getClaudeResetOffers(limits, now) : []), [limits, now])
  const needsSignIn = activeAccount?.needsSignIn === true
  const blocked =
    isClaudeResetBlocked(limits) || limits?.usageMetadata?.unverifiableOwner === true || needsSignIn
  const canRedeem = connected && supported && !isWsl && !blocked && offers.length > 0
  const accountLabel = activeAccount ? getManagedAccountPrimaryLabel(activeAccount) : null

  const activeFailedAttempt =
    failedAttempt &&
    failedAttempt.accountId === activeAccountId &&
    grantResetsLeft(limits, failedAttempt.grantId) === failedAttempt.resetsLeft &&
    offers.some((offer) => offer.grantId === failedAttempt.grantId)
      ? failedAttempt
      : null
  const resetFailed = activeFailedAttempt !== null

  const confirmation =
    confirming && connected && !blocked && !isWsl && confirming.accountId === activeAccountId
      ? confirming
      : null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const redeem = useCallback(
    async (offer: ClaudeResetOffer, accountId: string | null) => {
      if (!client || inFlightRef.current) {
        return
      }
      inFlightRef.current = true
      const resetsLeft = grantResetsLeft(limits, offer.grantId) ?? offer.resetsLeft
      const attempt = resolveClaudeResetAttempt(
        failedAttemptRef.current,
        { accountId, grantId: offer.grantId, resetsLeft },
        randomV4Uuid
      )
      failedAttemptRef.current = attempt
      setResetting(true)
      setFailedAttempt(null)
      let retryable = false
      try {
        const outcome = await requestClaudeResetGrant(client, {
          accountId: attempt.accountId,
          grantId: attempt.grantId,
          requestId: attempt.requestId
        })
        retryable = isRetryableClaudeResetOutcome(outcome)
        onNotice(getClaudeResetGrantOutcomeCopy(outcome))
      } catch (error) {
        retryable = true
        onNotice({
          title: translate('components.claudeResetGrant.failedTitle', "Reset didn't finish"),
          message: errorMessage(error)
        })
      } finally {
        inFlightRef.current = false
        const isCurrent = failedAttemptRef.current === attempt
        if (!retryable && isCurrent) {
          failedAttemptRef.current = null
        }
        if (mountedRef.current) {
          setFailedAttempt(retryable && isCurrent ? attempt : null)
          setResetting(false)
        }
        void onRefresh()
      }
    },
    [client, limits, onNotice, onRefresh]
  )

  const triggerReset = useCallback(() => {
    if (!canRedeem || accountMutationBusy || resetting || offers.length === 0) {
      return
    }
    if (activeFailedAttempt) {
      const retryOffer =
        offers.find((offer) => offer.grantId === activeFailedAttempt.grantId) ?? offers[0]
      void redeem(retryOffer, activeAccountId)
      return
    }
    // Pin offers when opening the sheet so a background refresh cannot swap what the user confirms.
    setConfirming({
      accountId: activeAccountId,
      accountLabel,
      offers,
      selectedKind: offers[0].kind
    })
  }, [
    accountLabel,
    accountMutationBusy,
    activeAccountId,
    activeFailedAttempt,
    canRedeem,
    offers,
    redeem,
    resetting
  ])

  const selectConfirmKind = useCallback((kind: ClaudeResetGrantKind) => {
    setConfirming((current) => (current ? { ...current, selectedKind: kind } : null))
  }, [])

  const acceptReset = useCallback(() => {
    if (!confirmation) {
      return
    }
    const picked =
      confirmation.offers.find((offer) => offer.kind === confirmation.selectedKind) ??
      confirmation.offers[0]
    const targetAccountId = confirmation.accountId
    setConfirming(null)
    if (picked) {
      void redeem(picked, targetAccountId)
    }
  }, [confirmation, redeem])

  const cancelReset = useCallback(() => setConfirming(null), [])

  return {
    supported,
    isWsl,
    summary,
    accountLabel,
    canRedeem,
    resetting,
    resetFailed,
    triggerReset,
    confirmation,
    selectConfirmKind,
    acceptReset,
    cancelReset
  }
}
