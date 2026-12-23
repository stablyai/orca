import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ClaudeRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getClaudeResetOffers,
  isRetryableClaudeResetOutcome,
  type ClaudeResetGrantKind,
  type ClaudeResetOffer
} from '../../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  hostSupportsClaudeResetGrant,
  redeemHostClaudeResetGrant
} from '@/runtime/provider-accounts/usage/runtime-claude-reset-grant-client'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { formatResetCreditExpiry } from '../usage/provider-usage-labels'
import { appStoreActions } from '@/store/actions'
const AUTH_BLOCKED: ReadonlySet<string> = new Set([
  'missing-credentials',
  'missing-scope',
  'stale-token',
  'keychain-unavailable'
])
type PendingAttempt = { accountKey: string; grantId: string; resetsLeft: number; requestId: string }
const grantLeft = (claude: ProviderRateLimits | null, id: string): number | null =>
  claude?.claudeResetGrants?.grants?.find((g) => g.id === id)?.resetsLeft ?? null
const attemptScope = (accountKey: string, grantId: string, left: number | null): string =>
  `${accountKey}:${grantId}:${left}`
async function runAttempt(run: () => Promise<ClaudeRateLimitResetOutcome>): Promise<boolean> {
  try {
    return isRetryableClaudeResetOutcome(await run())
  } catch {
    return true
  }
}
export function useClaudeResetAction(
  claude: ProviderRateLimits | null,
  hostEnvironmentId: string | null,
  hostSnapshot: ProviderAccountsSnapshot | null,
  checkHostSupport: boolean,
  enabled = true
) {
  const t = useTranslate()
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [skipFutureResetConfirm, setSkipFutureResetConfirm] = useState(false)
  const [selectedKind, setSelectedKind] = useState<ClaudeResetGrantKind | null>(null)
  const [isRedeemingReset, setIsRedeemingReset] = useState(false)
  const [failedScopeKey, setFailedScopeKey] = useState<string | null>(null)
  const [hostSupport, setHostSupport] = useState<[string, boolean] | null>(null)
  const [confirmedAccountId, setConfirmedAccountId] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const pendingAttemptRef = useRef<PendingAttempt | null>(null)
  const confirmRevisionRef = useRef(0)
  const confirmedScopeRef = useRef<string | null>(null)
  const skipResetConfirm = useAppStoreKey(
    'settings',
    (settings) => settings?.skipClaudeRateLimitResetConfirm === true
  )
  const localActiveAccountId = useAppStoreKey(
    'settings',
    (settings) =>
      settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
      settings?.activeClaudeManagedAccountId ??
      null
  )
  const updateSettings = appStoreActions.updateSettings
  const redeemLocalResetGrant = appStoreActions.redeemClaudeResetGrant
  const offers = useMemo(() => (claude ? getClaudeResetOffers(claude) : []), [claude])
  const failureKind = claude?.usageMetadata?.failureKind
  const resetBlocked =
    !claude ||
    claude.status === 'fetching' ||
    claude.status === 'unavailable' ||
    (claude.status === 'error' && Boolean(failureKind && AUTH_BLOCKED.has(failureKind)))
  const activeAccountId = hostEnvironmentId
    ? (hostSnapshot?.claude.activeAccountId ?? null)
    : localActiveAccountId
  const accountScopeKey = `${hostEnvironmentId ?? 'local'}:${activeAccountId ?? ''}:${claude?.usageMetadata?.readingAccount?.accountId ?? ''}`
  const resetScopeKey = `${accountScopeKey}:${offers.map((o) => `${o.kind}:${o.grantId}:${o.resetsLeft}`).join('|')}`
  const offerAvailable = enabled && !resetBlocked && offers.length > 0
  const offerAvailableRef = useRef(offerAvailable)
  const selectedOffer = offers.find((o) => o.kind === selectedKind) ?? offers[0] ?? null
  const resetFailed =
    failedScopeKey !== null &&
    offers.some(
      (o) =>
        attemptScope(accountScopeKey, o.grantId, grantLeft(claude, o.grantId)) === failedScopeKey
    )
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useLayoutEffect(() => {
    offerAvailableRef.current = offerAvailable
    if (
      !enabled ||
      resetBlocked ||
      (confirmedScopeRef.current !== null && confirmedScopeRef.current !== resetScopeKey)
    ) {
      confirmedScopeRef.current = null
      confirmRevisionRef.current += 1
      setResetConfirmOpen(false)
      setSkipFutureResetConfirm(false)
    }
    const pending = pendingAttemptRef.current
    if (
      pending &&
      (pending.accountKey !== accountScopeKey ||
        grantLeft(claude, pending.grantId) !== pending.resetsLeft ||
        !offers.some((o) => o.grantId === pending.grantId))
    ) {
      pendingAttemptRef.current = null
      setFailedScopeKey(null)
    }
  }, [accountScopeKey, claude, enabled, offerAvailable, offers, resetBlocked, resetScopeKey])
  useEffect(() => {
    if (!enabled || !checkHostSupport || !hostEnvironmentId) {
      return
    }
    let live = true
    hostSupportsClaudeResetGrant(hostEnvironmentId)
      .then((supported) => {
        if (live) {
          setHostSupport([hostEnvironmentId, supported])
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [enabled, checkHostSupport, hostEnvironmentId])
  const canRedeemCurrent = (): boolean =>
    offerAvailableRef.current &&
    mountedRef.current &&
    (hostEnvironmentId !== null ||
      useAppStore.getState().rateLimits.claudeTarget.runtime === 'host')
  const isOfferLive = (grantId: string): boolean =>
    claude !== null && getClaudeResetOffers(claude).some((o) => o.grantId === grantId)
  const handleConfirmOpenChange = (open: boolean): void => {
    if (!open) {
      confirmedScopeRef.current = null
      confirmRevisionRef.current += 1
      setSkipFutureResetConfirm(false)
    }
    setResetConfirmOpen(open)
  }
  const redeem = async (
    offer: ClaudeResetOffer,
    accountId: string | null,
    reserved = false
  ): Promise<void> => {
    if (
      resetBlocked ||
      (!reserved && inFlightRef.current) ||
      !canRedeemCurrent() ||
      !isOfferLive(offer.grantId)
    ) {
      if (reserved) {
        inFlightRef.current = false
      }
      return
    }
    inFlightRef.current = true
    const ex = pendingAttemptRef.current
    const left = grantLeft(claude, offer.grantId) ?? offer.resetsLeft
    const attempt: PendingAttempt =
      ex &&
      ex.accountKey === accountScopeKey &&
      ex.grantId === offer.grantId &&
      ex.resetsLeft === left
        ? ex
        : {
            accountKey: accountScopeKey,
            grantId: offer.grantId,
            resetsLeft: left,
            requestId: createNonSecureContextUuid()
          }
    pendingAttemptRef.current = attempt
    setIsRedeemingReset(true)
    setFailedScopeKey(null)
    const params = { accountId, grantId: attempt.grantId, requestId: attempt.requestId }
    const retryable = await runAttempt(() =>
      hostEnvironmentId
        ? redeemHostClaudeResetGrant(hostEnvironmentId, params).then((r) => r.outcome)
        : redeemLocalResetGrant(params)
    )
    inFlightRef.current = false
    const isCurrent = pendingAttemptRef.current === attempt
    if (!retryable && isCurrent) {
      pendingAttemptRef.current = null
    }
    if (mountedRef.current) {
      const key = attemptScope(attempt.accountKey, attempt.grantId, attempt.resetsLeft)
      setFailedScopeKey(retryable && isCurrent ? key : null)
      setIsRedeemingReset(false)
    }
  }
  const handleResetMenuSelect = (): void => {
    if (resetBlocked || inFlightRef.current || !canRedeemCurrent() || offers.length === 0) {
      return
    }
    if (resetFailed && pendingAttemptRef.current) {
      const retryOffer =
        offers.find((o) => o.grantId === pendingAttemptRef.current?.grantId) ?? offers[0]
      void redeem(retryOffer, activeAccountId)
      return
    }
    if (skipResetConfirm && offers.length === 1) {
      void redeem(offers[0], activeAccountId)
      return
    }
    setSelectedKind(offers[0].kind)
    setConfirmedAccountId(activeAccountId)
    confirmedScopeRef.current = resetScopeKey
    setSkipFutureResetConfirm(false)
    setResetConfirmOpen(true)
  }
  const handleConfirmReset = async (): Promise<void> => {
    const targetOffer = selectedOffer
    if (!targetOffer || resetBlocked || inFlightRef.current || !canRedeemCurrent()) {
      return
    }
    if (!isOfferLive(targetOffer.grantId)) {
      handleConfirmOpenChange(false)
      return
    }
    inFlightRef.current = true
    const revision = confirmRevisionRef.current
    if (skipFutureResetConfirm && offers.length === 1) {
      try {
        await updateSettings({ skipClaudeRateLimitResetConfirm: true })
      } catch (error) {
        console.error('Failed to save Claude reset confirmation preference:', error)
      }
    }
    if (
      revision !== confirmRevisionRef.current ||
      !canRedeemCurrent() ||
      !isOfferLive(targetOffer.grantId)
    ) {
      inFlightRef.current = false
      handleConfirmOpenChange(false)
      return
    }
    setResetConfirmOpen(false)
    setSkipFutureResetConfirm(false)
    await redeem(targetOffer, confirmedAccountId, true)
  }
  const redeemable = hostEnvironmentId
    ? hostSnapshot !== null &&
      !claude?.usageMetadata?.unverifiableOwner &&
      hostSupport?.[0] === hostEnvironmentId &&
      hostSupport[1]
    : true
  const resetCreditCount = claude?.rateLimitResetCredits?.availableCount ?? null
  const resetCreditExpiry =
    resetCreditCount !== null
      ? formatResetCreditExpiry(claude?.rateLimitResetCredits?.nextExpiresAt, resetCreditCount, t)
      : null
  return {
    canRedeemReset: enabled && redeemable && offers.length > 0,
    confirmedAccountId,
    handleConfirmReset,
    handleResetMenuSelect,
    isRedeemingReset,
    offers,
    resetBlocked,
    resetConfirmOpen: resetConfirmOpen && !resetBlocked && selectedOffer !== null,
    resetCreditCount,
    resetCreditExpiry,
    resetFailed,
    selectedOffer,
    setResetConfirmOpen: handleConfirmOpenChange,
    setSelectedKind,
    setSkipFutureResetConfirm,
    skipFutureResetConfirm
  }
}
