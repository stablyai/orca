import type { RpcResultByMethod } from '../../../../../shared/rpc-contract/rpc-result-by-method'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { agentSessionUsageAccountLabel } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-usage-account-label'
import { useState } from 'react'
import {
  useNativeChatViewGuard,
  useNativeChatViewRef
} from '../pane/ownership/native-chat-view-memory'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AgentSessionAccountUsage } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import type { CodexRateLimitResetOutcome } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { ProviderIdentityCard } from '../../status-bar/accounts/ProviderIdentityCard'
import {
  CodexResetConfirmation,
  CodexResetCredits
} from '../../status-bar/accounts/CodexResetCredits'
import { formatResetCreditExpiry, ProviderIcon } from '../../status-bar/usage/provider-usage-labels'
import { canOfferReset } from '../../status-bar/usage/usage-row-actions'
import { useResetExpiryClock } from '../../status-bar/usage/useResetCountdownClock'
import { usageResetTimes } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'

type UsageResult = Extract<AgentSessionAccountUsage, { status: 'ok' }>

function resetOutcomeNotice(outcome: CodexRateLimitResetOutcome): string {
  switch (outcome) {
    case 'reset':
      return translate('components.native-chat.usage.outcome.reset', 'Codex limits were reset.')
    case 'nothingToReset':
      return translate(
        'components.native-chat.usage.outcome.nothingToReset',
        'Nothing to reset right now.'
      )
    case 'noCredit':
      return translate(
        'components.native-chat.usage.outcome.noCredit',
        'No Codex reset credit is left on this account.'
      )
    case 'alreadyRedeemed':
      return translate(
        'components.native-chat.usage.outcome.alreadyRedeemed',
        'That reset credit was already used.'
      )
  }
}

export function NativeChatAccountUsageCard({
  provider,
  result,
  notice,
  target,
  onRetry
}: {
  provider: string
  result: AgentSessionAccountUsage | null
  notice: string | null
  target: RuntimeClientTarget
  onRetry: (notice?: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const message =
    result === null
      ? null
      : result.status === 'failed'
        ? t('components.native-chat.usage.failed', "{{provider}} usage couldn't be loaded.", {
            provider: getProviderDisplayName(provider)
          })
        : result.status === 'unsupported'
          ? result.reason === 'codexVersion'
            ? t(
                'components.native-chat.usage.codexVersion',
                'This Codex version doesn’t report usage. Update Codex.'
              )
            : t(
                'components.native-chat.usage.apiKeyAuth',
                'Codex usage isn’t available with an API key. Sign in to Codex with a ChatGPT account to view usage.'
              )
          : null
  const retry = (
    <Button variant="outline" size="xs" onClick={() => onRetry(notice)}>
      {t('components.native-chat.usage.retry', 'Try again')}
    </Button>
  )
  const accountHeading = (
    <div className="mb-2 text-xs text-muted-foreground">
      {t('components.native-chat.usage.account', 'Account used by this chat')}
    </div>
  )
  const accountLabel =
    result?.status === 'ok'
      ? agentSessionUsageAccountLabel(result.account, t, result.rateLimits.provider)
      : undefined
  const runningLabel =
    result?.status === 'ok' && result.runningAccount
      ? agentSessionUsageAccountLabel(result.runningAccount, t, result.rateLimits.provider)
      : undefined
  return (
    <div className="p-3 text-sm text-foreground">
      {result === null ? (
        <>
          {accountHeading}
          <LoadingUsageCard provider={provider} />
        </>
      ) : result.status === 'ok' ? (
        <>
          {runningLabel && runningLabel !== accountLabel ? (
            <div className="mb-2 space-y-2 text-xs text-muted-foreground">
              <div className="break-words text-foreground">
                {t(
                  'components.native-chat.usage.runningAccount',
                  'This chat is running on {{account}}',
                  { account: runningLabel }
                )}
              </div>
              <div>{t('components.native-chat.usage.selectedAccount', 'Selected account')}</div>
            </div>
          ) : (
            accountHeading
          )}
          <ProviderIdentityCard
            p={result.rateLimits}
            accountLabel={accountLabel}
            usagePercentageDisplay={display}
            statusContent={
              result.rateLimits.status === 'unavailable' &&
              !result.rateLimits.error &&
              !result.rateLimits.usageMetadata?.chatBilledMethod ? (
                <div className="text-muted-foreground">
                  {t(
                    'components.native-chat.usage.noQuota',
                    "Quota isn't available for this account."
                  )}
                </div>
              ) : undefined
            }
            footer={
              <>
                {result.rateLimits.provider === 'codex' ? (
                  <ChatUsageReset result={result} target={target} onRefresh={onRetry} />
                ) : null}
                {result.rateLimits.status === 'error' ? retry : null}
              </>
            }
          />
        </>
      ) : (
        <div className="flex items-center gap-2">
          {message}
          {result.status === 'failed' ? retry : null}
        </div>
      )}
      {/* A reset's outcome outlives the refresh it triggered, whether that refresh succeeds or not. */}
      {notice ? <div className="mt-2 text-xs text-muted-foreground">{notice}</div> : null}
    </div>
  )
}

/** The loaded card's layout with one usage window, so loading shows roughly the loaded size. */
function LoadingUsageCard({ provider }: { provider: string }): React.JSX.Element {
  const t = useTranslate()
  const line = 'block rounded bg-foreground/10'
  return (
    <div className="w-full space-y-2 text-xs" aria-busy="true">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <ProviderIcon provider={provider} />
          {getProviderDisplayName(provider)}
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          {t('components.native-chat.usage.loading', 'Loading {{provider}} usage…', {
            provider: getProviderDisplayName(provider)
          })}
        </span>
      </div>
      <Card size="sm">
        <div className="space-y-3 px-2.5">
          <div className="text-sm">
            <span className={`${line} h-5 w-40`} />
          </div>
          <div className="space-y-1">
            <span className={`${line} h-4 w-14`} />
            <div className="h-[6px] w-full rounded-full bg-foreground/10" />
            <span className={`${line} h-4 w-16`} />
          </div>
          <span className={`${line} h-4 w-36`} />
        </div>
      </Card>
    </div>
  )
}

function ChatUsageReset({
  result,
  target,
  onRefresh
}: {
  result: UsageResult
  target: RuntimeClientTarget
  onRefresh: (notice: string | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [confirm, setConfirm] = useState(false)
  const [skip, setSkip] = useState(false)
  // Kept with the chat tab, as is the attempt's idempotency key: a view released mid-redeem returns still
  // redeeming, and a retry reuses the key, so a credit is never spent twice.
  const [busy, setBusy, readBusy] = useNativeChatViewGuard('usage-reset-credit', false)
  const [failed, setFailed] = useState(false)
  const attemptRef = useNativeChatViewRef<{
    idempotencyKey: string
    expectedScope: NonNullable<UsageResult['reset']>['expectedScope']
  } | null>('usage-reset-credit-attempt', null)
  const skipConfirm = useAppStoreKey(
    'settings',
    (settings) => settings?.skipCodexRateLimitResetConfirm === true
  )
  const now = useResetExpiryClock(usageResetTimes(result.rateLimits))
  const credits = result.rateLimits.rateLimitResetCredits
  const count = result.reset?.available ?? credits?.availableCount
  if (!busy && (!count || count <= 0)) {
    return null
  }
  const resetRateLimits = result.reset
    ? {
        ...result.rateLimits,
        rateLimitResetCredits: {
          availableCount: result.reset.available,
          nextExpiresAt: result.reset.expiresAt
        }
      }
    : result.rateLimits
  const redeem = async (): Promise<void> => {
    if (readBusy() || !result.reset) {
      return
    }
    if (attemptRef.current == null) {
      attemptRef.current = {
        idempotencyKey: createBrowserUuid(),
        expectedScope: result.reset.expectedScope
      }
    }
    setBusy(true)
    setFailed(false)
    setConfirm(false)
    try {
      const reply = await callRuntimeRpc<RpcResultByMethod['accounts.consumeCodexResetCredit']>(
        target,
        'accounts.consumeCodexResetCredit',
        attemptRef.current
      )
      attemptRef.current = null
      // A changed offer carries no outcome: the refreshed card shows the current offer.
      onRefresh(reply?.outcome ? resetOutcomeNotice(reply.outcome) : null)
    } catch {
      setFailed(true)
    }
    setBusy(false)
  }
  return (
    <>
      <CodexResetCredits
        resetCreditCount={count ?? 0}
        resetCreditExpiry={formatResetCreditExpiry(
          result.reset?.expiresAt ?? credits?.nextExpiresAt,
          count ?? 0,
          t
        )}
        canRedeemReset={
          busy ||
          canOfferReset(resetRateLimits, {
            canRedeemReset: (result.reset?.available ?? 0) > 0,
            now
          })
        }
        isRedeemingReset={busy}
        onReset={() => {
          if (skipConfirm || attemptRef.current) {
            void redeem()
          } else {
            setSkip(false)
            setConfirm(true)
          }
        }}
      />
      {failed ? (
        <div className="mt-2 flex items-center gap-2 text-xs">
          {t(
            'components.native-chat.usage.resetFailed',
            'Codex limits couldn’t be reset. Try again.'
          )}
          <Button variant="outline" size="xs" onClick={() => void redeem()} disabled={busy}>
            {t('common.retry', 'Retry')}
          </Button>
        </div>
      ) : null}
      <CodexResetConfirmation
        open={confirm}
        onOpenChange={setConfirm}
        accountLabel={agentSessionUsageAccountLabel(result.account, t, result.rateLimits.provider)}
        skipFutureResetConfirm={skip}
        onSkipChange={setSkip}
        isRedeemingReset={busy}
        onConfirm={async () => {
          if (skip) {
            try {
              await useAppStore.getState().updateSettings({ skipCodexRateLimitResetConfirm: true })
            } catch {
              /* The confirmed reset can proceed without saving this preference. */
            }
          }
          await redeem()
        }}
      />
    </>
  )
}
