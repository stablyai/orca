import { Loader2, RotateCcw } from 'lucide-react'
import React from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../store'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'
import { formatResetCreditExpiry } from './usage/provider-usage-panel'
import type { RemoteUsageOwner } from './usage/use-owner-usage-rate-limits'
import {
  consumeHostZcodeResetCredit,
  hostSupportsZcodeResetCredit
} from '@/runtime/provider-accounts/usage/runtime-zcode-reset-credit-client'

type ResetCreditType = 'FIVE_HOUR' | 'WEEK'
type ResetContext = { scope: string | undefined; owner: string; ready: boolean }
type ResetConfirmation = {
  resetType: ResetCreditType
  expectedScope: string
  context: ResetContext
  recovery: boolean
}

/** The per-window confirm copy; the GLM plan issues five-hour and weekly cards separately. */
function confirmCopyOf(resetType: ResetCreditType): { title: string; body: string } {
  return resetType === 'WEEK'
    ? {
        title: translate(
          'auto.components.status.bar.StatusBar.zcode.weekCardTitle',
          'Use a weekly rate-limit reset?'
        ),
        body: translate(
          'auto.components.status.bar.StatusBar.zcode.weekCardBody',
          'This spends one GLM Coding Plan weekly rate-limit reset on this account and resets its weekly usage window immediately.'
        )
      }
    : {
        title: translate(
          'auto.components.status.bar.StatusBar.zcode.resetCreditTitle',
          'Use a rate-limit reset?'
        ),
        body: translate(
          'auto.components.status.bar.StatusBar.zcode.resetCreditBody',
          'This spends one GLM Coding Plan rate-limit reset on this account and resets its five-hour usage window immediately.'
        )
      }
}

/** The zcode reset-credit (重置卡) block for the provider details menu: inventory label, the
 *  redeem actions, and their confirm dialog. Renders nothing while no inventory is reported. */
export function ZcodeResetCreditAction({
  zcode,
  remoteOwner = null,
  remoteUnreachable = false
}: {
  zcode: ProviderRateLimits
  remoteOwner?: RemoteUsageOwner | null
  remoteUnreachable?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const consumeZcodeResetCredit = useAppStore((s) => s.consumeZcodeResetCredit)
  const skipConfirm = useAppStore((s) => s.settings?.skipZcodeResetCreditConfirm)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const [isRedeeming, setIsRedeeming] = React.useState(false)
  const [pending, setPending] = React.useState<ResetConfirmation | null>(null)
  const [failure, setFailure] = React.useState<string | null>(null)
  const [skipFuture, setSkipFuture] = React.useState(false)
  const redeemingRef = React.useRef(false)
  const mountedRef = React.useRef(true)
  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const environmentId = remoteOwner?.environmentId ?? null
  const capabilityContext = React.useMemo(
    () => ({ environmentId, remoteUnreachable }),
    [environmentId, remoteUnreachable]
  )
  const [capability, setCapability] = React.useState<{
    context: typeof capabilityContext
    supported: boolean
  } | null>(null)
  React.useEffect(() => {
    if (!environmentId || remoteUnreachable) {
      return
    }
    let active = true
    void hostSupportsZcodeResetCredit(environmentId)
      .then((supported) => {
        if (active) {
          setCapability({ context: capabilityContext, supported })
        }
      })
      .catch(() => {
        if (active) {
          setCapability({ context: capabilityContext, supported: false })
        }
      })
    return () => {
      active = false
    }
  }, [environmentId, remoteUnreachable, capabilityContext])
  const hostReady =
    !remoteOwner ||
    Boolean(environmentId && capability?.context === capabilityContext && capability.supported)
  const credits = zcode.rateLimitResetCredits
  const recovery = zcode.zcodeResetRecovery
  const scope = recovery?.confirmationScope ?? credits?.confirmationScope
  const owner =
    remoteOwner?.environmentId ?? remoteOwner?.wslDistro ?? (remoteOwner ? 'unresolved' : 'local')
  const ready =
    hostReady &&
    !remoteUnreachable &&
    Boolean(scope) &&
    (zcode.status === 'ok' || Boolean(recovery))
  const context = React.useMemo<ResetContext>(
    () => ({ scope, owner, ready }),
    [scope, owner, ready]
  )
  const contextRef = React.useRef<ResetContext | null>(null)
  React.useLayoutEffect(() => {
    contextRef.current = context
    return () => {
      contextRef.current = null
    }
  }, [context])
  const count = credits?.availableCount ?? 0
  const weekCount = credits?.weekAvailableCount ?? 0
  const expiry = count !== null ? formatResetCreditExpiry(credits?.nextExpiresAt, count) : null
  const weekExpiry =
    weekCount > 0 ? formatResetCreditExpiry(credits?.weekNextExpiresAt, weekCount) : null

  const redeem = async (intent: ResetConfirmation, remember = false): Promise<boolean> => {
    if (redeemingRef.current || contextRef.current !== intent.context || !intent.context.ready) {
      return false
    }
    redeemingRef.current = true
    setIsRedeeming(true)
    setFailure(null)
    let success = false
    try {
      if (remember) {
        await updateSettings({ skipZcodeResetCreditConfirm: true })
      }
      if (contextRef.current === intent.context && intent.context.ready) {
        if (environmentId) {
          await consumeHostZcodeResetCredit(environmentId, intent.resetType, intent.expectedScope)
        } else if (!remoteOwner) {
          await consumeZcodeResetCredit(intent.resetType, intent.expectedScope)
        }
        success = Boolean(environmentId) || !remoteOwner
      }
    } catch (error) {
      if (contextRef.current === intent.context) {
        setFailure(error instanceof Error ? error.message : String(error))
      }
    }
    redeemingRef.current = false
    if (mountedRef.current) {
      setIsRedeeming(false)
    }
    return success
  }

  const requestReset = (resetType: ResetCreditType): void => {
    if (!scope || !context.ready || contextRef.current !== context) {
      return
    }
    const intent = {
      resetType,
      expectedScope: scope,
      context,
      recovery: recovery?.pendingTypes.includes(resetType) ?? false
    }
    setSkipFuture(false)
    setFailure(null)
    if (skipConfirm && !intent.recovery) {
      void redeem(intent).then((success) => {
        if (!success && contextRef.current === intent.context) {
          setPending(intent)
        }
      })
      return
    }
    setPending(intent)
  }

  if (count === 0 && weekCount === 0 && !recovery?.pendingTypes.length) {
    return null
  }
  const confirming = pending !== null && pending.context === context && context.ready
  const confirmCopy = pending !== null ? confirmCopyOf(pending.resetType) : null

  return (
    <>
      <Dialog open={confirming} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent
          surface="security"
          className="z-[80] sm:max-w-[420px]"
          overlayClassName="z-[80]"
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        >
          <DialogHeader>
            <DialogTitle>
              {pending?.recovery ? t('statusBar.attention.retry', 'Retry') : confirmCopy?.title}
            </DialogTitle>
            <DialogDescription>
              {pending?.recovery
                ? t(
                    'auto.components.status.bar.StatusBar.zcode.resetUnconfirmed',
                    'The reset was not confirmed. If the reply was lost, retry uses the saved attempt.'
                  )
                : confirmCopy?.body}
            </DialogDescription>
          </DialogHeader>
          {failure ? (
            <div role="alert" className="flex flex-col gap-1 text-xs">
              <p className="text-destructive">{failure}</p>
              <p className="text-muted-foreground">
                {t(
                  'auto.components.status.bar.StatusBar.zcode.resetUnconfirmed',
                  'The reset was not confirmed. If the reply was lost, retry uses the saved attempt.'
                )}
              </p>
            </div>
          ) : null}
          {!pending?.recovery ? (
            <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-xs text-foreground/80 transition-colors hover:text-foreground">
              <Checkbox
                checked={skipFuture}
                onCheckedChange={(checked) => setSkipFuture(checked === true)}
              />
              <span>{t('auto.components.status.bar.StatusBar.f077f586db', "Don't ask again")}</span>
            </label>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPending(null)}>
              {t('auto.components.status.bar.StatusBar.c0e972d726', 'Cancel')}
            </Button>
            <Button
              onClick={() => {
                void (async () => {
                  if (pending === null) {
                    return
                  }
                  const success = await redeem(pending, skipFuture)
                  if (success && contextRef.current === pending.context) {
                    setPending(null)
                    setSkipFuture(false)
                  }
                })()
              }}
              disabled={isRedeeming || !context.ready}
            >
              {isRedeeming ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RotateCcw className="size-4" />
              )}
              {isRedeeming
                ? t('auto.components.status.bar.StatusBar.25d8bbde69', 'Using reset…')
                : pending?.recovery
                  ? t('statusBar.attention.retry', 'Retry')
                  : t('auto.components.status.bar.StatusBar.e159fc1fd7', 'Reset now')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DropdownMenuLabel>
        <div>
          {count === 1
            ? t(
                'auto.components.status.bar.StatusBar.zcode.oneFiveHourCard',
                '1 five-hour rate-limit reset available'
              )
            : t(
                'auto.components.status.bar.StatusBar.zcode.fiveHourCards',
                '{{value0}} five-hour rate-limit resets available',
                { value0: count }
              )}
        </div>
        {expiry ? <div className="text-2xs font-normal text-muted-foreground">{expiry}</div> : null}
        {weekCount > 0 ? (
          <>
            <div>
              {weekCount === 1
                ? t(
                    'auto.components.status.bar.StatusBar.zcode.oneWeekCard',
                    '1 weekly rate-limit reset available'
                  )
                : t(
                    'auto.components.status.bar.StatusBar.zcode.weekCards',
                    '{{value0}} weekly rate-limit resets available',
                    { value0: weekCount }
                  )}
            </div>
            {weekExpiry ? (
              <div className="text-2xs font-normal text-muted-foreground">{weekExpiry}</div>
            ) : null}
          </>
        ) : null}
      </DropdownMenuLabel>
      {count > 0 || recovery?.pendingTypes.includes('FIVE_HOUR') ? (
        <DropdownMenuItem
          disabled={isRedeeming || !context.ready}
          onSelect={(event) => {
            event.preventDefault()
            requestReset('FIVE_HOUR')
          }}
        >
          {isRedeeming ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
          {isRedeeming
            ? t('auto.components.status.bar.StatusBar.25d8bbde69', 'Using reset…')
            : recovery?.pendingTypes.includes('FIVE_HOUR')
              ? t('statusBar.attention.retry', 'Retry')
              : t('auto.components.status.bar.StatusBar.e159fc1fd7', 'Reset now')}
        </DropdownMenuItem>
      ) : null}
      {weekCount > 0 || recovery?.pendingTypes.includes('WEEK') ? (
        <DropdownMenuItem
          disabled={isRedeeming || !context.ready}
          onSelect={(event) => {
            event.preventDefault()
            requestReset('WEEK')
          }}
        >
          {isRedeeming ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
          {recovery?.pendingTypes.includes('WEEK')
            ? `${t('statusBar.attention.retry', 'Retry')} — ${t('auto.components.status.bar.StatusBar.zcode.useWeekCard', 'Use weekly reset')}`
            : t('auto.components.status.bar.StatusBar.zcode.useWeekCard', 'Use weekly reset')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
    </>
  )
}
