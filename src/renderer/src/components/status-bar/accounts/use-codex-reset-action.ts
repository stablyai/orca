import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  CodexRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  buildActiveCodexResetCreditExpectedScope,
  type CodexResetCreditExpectedScope
} from '../../../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  consumeHostCodexResetCredit,
  getUnansweredHostCodexResetAccountId,
  hasUnansweredHostCodexReset,
  hostSupportsCodexResetCredit
} from '@/runtime/provider-accounts/usage/runtime-codex-reset-credit-client'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { canOfferReset } from '../usage/usage-row-actions'
import {
  formatCodexResetFailureMessage,
  formatCodexResetOutcomeNotice
} from './codex-reset-outcome-copy'
import { getCodexResetProjection } from './codex-switcher-projection'
import { appStoreActions } from '@/store/actions'
import {
  isCodexResetAttemptScopeCurrent,
  readActiveLocalCodexAccountId,
  readVisibleCodexResetHostId,
  recordCodexResetSurfaceScope,
  type CodexResetActionSurface
} from './codex-reset-attempt-scope'

export type { CodexResetActionSurface }

type CodexResetAttemptResult =
  | {
      ok: true
      outcome: CodexRateLimitResetOutcome | null
      rejectedBeforeProvider?: boolean
      accountId?: string
    }
  | { ok: false; error: unknown }

async function runResetAttempt(
  run: () => Promise<Omit<Extract<CodexResetAttemptResult, { ok: true }>, 'ok'>>
): Promise<CodexResetAttemptResult> {
  try {
    return { ok: true, ...(await run()) }
  } catch (error) {
    return { ok: false, error }
  }
}

function notifyCodexResetAttempt(result: CodexResetAttemptResult): void {
  if (!result.ok) {
    const title = formatCodexResetFailureMessage()
    const detail = readIpcErrorMessage(result.error)
    toast.error(title, detail && detail !== title ? { description: detail } : undefined)
    return
  }
  if (result.outcome === 'reset') {
    toast.success(formatCodexResetOutcomeNotice('reset'))
    return
  }
  if (result.outcome !== null) {
    toast.info(formatCodexResetOutcomeNotice(result.outcome))
    return
  }
  if (result.rejectedBeforeProvider) {
    toast.error(formatCodexResetFailureMessage())
  }
}

/** The status bar's Codex reset: this desktop's login locally, the owning host's account remotely. */
export function useCodexResetAction(
  codex: ProviderRateLimits,
  hostEnvironmentId: string | null,
  hostSnapshot: ProviderAccountsSnapshot | null,
  menuOpen: boolean,
  enabled = true,
  surface: CodexResetActionSurface = 'status-bar'
) {
  const t = useTranslate()
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [skipFutureResetConfirm, setSkipFutureResetConfirm] = useState(false)
  const [isRedeemingReset, setIsRedeemingReset] = useState(false)
  const [failedScopeKey, setFailedScopeKey] = useState<string | null>(null)
  const [hostSupport, setHostSupport] = useState<{
    environmentId: string
    supported: boolean
  } | null>(null)
  const [confirmedScope, setConfirmedScope] = useState<CodexResetCreditExpectedScope | null>(null)
  const mountedRef = useRef(true)
  const resetConfirmationRevision = useRef(0)
  const skipResetConfirm = useAppStoreKey(
    'settings',
    (settings) => settings?.skipCodexRateLimitResetConfirm === true
  )
  const localActiveAccountId = useAppStoreKey('settings', (settings) =>
    readActiveLocalCodexAccountId(settings)
  )
  const updateSettings = appStoreActions.updateSettings
  const consumeLocalResetCredit = appStoreActions.consumeCodexRateLimitResetCredit
  const resetBlocked =
    codex.status === 'fetching' || (codex.status === 'error' && isCodexUsageSignInRequired(codex))
  const offerCount = codex.rateLimitResetCredits?.availableCount ?? 0
  // Why: a confirmation names the offer it was opened for; a refresh that changes it must not spend.
  const offerKey = `${offerCount}:${codex.rateLimitResetCredits?.nextExpiresAt ?? ''}`
  const offerAvailable = canOfferReset(codex, { canRedeemReset: !resetBlocked && offerCount > 0 })
  const offerAvailableRef = useRef(offerAvailable)

  // Why: scope the host's spend to the account and offer this menu shows.
  const hostScope =
    hostSnapshot?.rateLimits && !hostSnapshot.rateLimits.codex?.usageMetadata?.unverifiableOwner
      ? buildActiveCodexResetCreditExpectedScope({
          codex: hostSnapshot.codex,
          rateLimits: hostSnapshot.rateLimits
        })
      : null
  const accountScopeKey = hostEnvironmentId
    ? `${hostEnvironmentId}:${hostSnapshot?.codex.activeAccountId ?? ''}`
    : `local:${localActiveAccountId ?? ''}`
  const latestAccountScopeKeyRef = useRef(accountScopeKey)
  const resetScopeKey = hostEnvironmentId
    ? `${hostEnvironmentId}:${hostScope?.accountId ?? ''}:${hostScope?.accountRevision ?? ''}:${hostScope?.offerRevision ?? ''}:${offerKey}`
    : `local:${localActiveAccountId ?? ''}:${codex.usageMetadata?.readingAccount?.accountId ?? ''}:${offerKey}`
  const canReusePendingAttempt =
    hostEnvironmentId !== null
      ? hasUnansweredHostCodexReset(hostEnvironmentId)
      : localActiveAccountId !== null
  const resetFailed =
    failedScopeKey !== null && failedScopeKey === resetScopeKey && canReusePendingAttempt

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useLayoutEffect(() => {
    if (resetBlocked || !offerAvailable) {
      resetConfirmationRevision.current += 1
      setResetConfirmOpen(false)
      setSkipFutureResetConfirm(false)
    }
  }, [resetBlocked, offerAvailable])

  // Why: handlers and the post-write recheck run after commit, so they read the committed offer.
  useLayoutEffect(() => {
    offerAvailableRef.current = offerAvailable
  }, [offerAvailable])

  useLayoutEffect(() => {
    latestAccountScopeKeyRef.current = accountScopeKey
    recordCodexResetSurfaceScope(surface, accountScopeKey)
  }, [accountScopeKey, surface])

  const confirmedOfferKey = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (confirmedOfferKey.current !== null && confirmedOfferKey.current !== resetScopeKey) {
      confirmedOfferKey.current = null
      resetConfirmationRevision.current += 1
      setResetConfirmOpen(false)
      setSkipFutureResetConfirm(false)
    }
  }, [resetScopeKey])

  useEffect(() => {
    if (!enabled || !menuOpen || !hostEnvironmentId) {
      return
    }
    let live = true
    hostSupportsCodexResetCredit(hostEnvironmentId)
      .then((supported) => {
        if (live) {
          setHostSupport({ environmentId: hostEnvironmentId, supported })
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [enabled, menuOpen, hostEnvironmentId])

  const canRedeemCurrentReset = (): boolean =>
    enabled &&
    (offerAvailableRef.current || resetFailed) &&
    mountedRef.current &&
    (hostEnvironmentId !== null || useAppStore.getState().rateLimits.codexTarget.runtime === 'host')

  const redeem = async (scope: CodexResetCreditExpectedScope | null): Promise<void> => {
    if (resetBlocked || isRedeemingReset || !canRedeemCurrentReset()) {
      return
    }
    const attemptScopeKey = resetScopeKey
    const startVisibleHostId = readVisibleCodexResetHostId()
    const initialAttemptAccountId = hostEnvironmentId
      ? (getUnansweredHostCodexResetAccountId(hostEnvironmentId) ??
        scope?.accountId ??
        hostSnapshot?.codex.activeAccountId ??
        '')
      : (localActiveAccountId ?? '')
    const initialAttemptAccountScopeKey = hostEnvironmentId
      ? `${hostEnvironmentId}:${initialAttemptAccountId}`
      : `local:${initialAttemptAccountId}`
    setIsRedeemingReset(true)
    setFailedScopeKey(null)
    const result = await runResetAttempt(async () => {
      if (hostEnvironmentId) {
        const reply = await consumeHostCodexResetCredit(hostEnvironmentId, scope)
        if (reply && 'outcome' in reply) {
          return { outcome: reply.outcome, accountId: reply.accountId }
        }
        return { outcome: null, rejectedBeforeProvider: true, accountId: reply?.accountId }
      }
      return { outcome: await consumeLocalResetCredit() }
    })
    const effectiveAttemptAccountScopeKey =
      hostEnvironmentId && result.ok && result.accountId !== undefined
        ? `${hostEnvironmentId}:${result.accountId}`
        : initialAttemptAccountScopeKey
    if (
      isCodexResetAttemptScopeCurrent({
        mounted: mountedRef.current,
        surface,
        hostEnvironmentId,
        attemptAccountScopeKey: effectiveAttemptAccountScopeKey,
        latestMountedScopeKey: latestAccountScopeKeyRef.current,
        startVisibleHostId
      })
    ) {
      notifyCodexResetAttempt(result)
    }
    if (mountedRef.current) {
      setFailedScopeKey(result.ok ? null : attemptScopeKey)
      setIsRedeemingReset(false)
    }
  }

  const handleResetMenuSelect = (): void => {
    if (resetBlocked || !canRedeemCurrentReset()) {
      return
    }
    if (skipResetConfirm || resetFailed) {
      void redeem(hostScope)
      return
    }
    // Why: the confirmation names one account; a host switch while it is open must not spend another's credit.
    setConfirmedScope(hostScope)
    confirmedOfferKey.current = resetScopeKey
    setSkipFutureResetConfirm(false)
    setResetConfirmOpen(true)
  }

  const handleConfirmReset = async (): Promise<void> => {
    if (resetBlocked || isRedeemingReset || !canRedeemCurrentReset()) {
      return
    }
    const revision = resetConfirmationRevision.current
    if (skipFutureResetConfirm) {
      try {
        await updateSettings({ skipCodexRateLimitResetConfirm: true })
      } catch (error) {
        console.error('Failed to save Codex reset confirmation preference:', error)
      }
    }
    // Why: the offer can change or run out while the preference write is in flight.
    if (revision !== resetConfirmationRevision.current || !canRedeemCurrentReset()) {
      return
    }
    setResetConfirmOpen(false)
    setSkipFutureResetConfirm(false)
    await redeem(confirmedScope)
  }

  const redeemable = hostEnvironmentId
    ? hostScope !== null &&
      hostSupport?.environmentId === hostEnvironmentId &&
      hostSupport.supported
    : true
  return {
    ...getCodexResetProjection(codex, enabled && redeemable, t),
    /** The host account the open confirmation will spend for, so its label can't drift. */
    confirmedResetAccountId: confirmedScope?.accountId ?? null,
    handleConfirmReset,
    handleResetMenuSelect,
    isRedeemingReset,
    resetBlocked,
    resetConfirmOpen: resetConfirmOpen && !resetBlocked,
    resetFailed,
    setResetConfirmOpen,
    setSkipFutureResetConfirm,
    skipFutureResetConfirm
  }
}
