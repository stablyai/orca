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

type ResetCreditType = 'FIVE_HOUR' | 'WEEK'
type ResetConfirmation = { resetType: ResetCreditType; expectedScope: string }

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
  zcode
}: {
  zcode: ProviderRateLimits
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

  const credits = zcode.rateLimitResetCredits
  const scope = credits?.confirmationScope
  const count = credits?.availableCount ?? null
  const weekCount = credits?.weekAvailableCount ?? 0
  const expiry = count !== null ? formatResetCreditExpiry(credits?.nextExpiresAt, count) : null
  const weekExpiry =
    weekCount > 0 ? formatResetCreditExpiry(credits?.weekNextExpiresAt, weekCount) : null

  const redeem = async (intent: ResetConfirmation, remember = false): Promise<boolean> => {
    if (redeemingRef.current || intent.expectedScope !== scope) {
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
      await consumeZcodeResetCredit(intent.resetType, intent.expectedScope)
      success = true
    } catch (error) {
      if (mountedRef.current) {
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
    if (!scope || zcode.status !== 'ok') {
      return
    }
    const intent = { resetType, expectedScope: scope }
    setSkipFuture(false)
    setFailure(null)
    if (skipConfirm) {
      void redeem(intent).then((success) => {
        if (!success && mountedRef.current) {
          setPending(intent)
        }
      })
      return
    }
    setPending(intent)
  }

  if (count === null || (count === 0 && weekCount === 0)) {
    return null
  }
  const confirming = pending !== null && pending.expectedScope === scope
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
            <DialogTitle>{confirmCopy?.title}</DialogTitle>
            <DialogDescription>{confirmCopy?.body}</DialogDescription>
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
          <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-xs text-foreground/80 transition-colors hover:text-foreground">
            <Checkbox
              checked={skipFuture}
              onCheckedChange={(checked) => setSkipFuture(checked === true)}
            />
            <span>{t('auto.components.status.bar.StatusBar.f077f586db', "Don't ask again")}</span>
          </label>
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
                  if (success && mountedRef.current) {
                    setPending(null)
                    setSkipFuture(false)
                  }
                })()
              }}
              disabled={isRedeeming || !scope || zcode.status !== 'ok'}
            >
              {isRedeeming ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RotateCcw className="size-4" />
              )}
              {isRedeeming
                ? t('auto.components.status.bar.StatusBar.25d8bbde69', 'Using reset…')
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
      {count > 0 ? (
        <DropdownMenuItem
          disabled={isRedeeming || !scope || zcode.status !== 'ok'}
          onSelect={(event) => {
            event.preventDefault()
            requestReset('FIVE_HOUR')
          }}
        >
          {isRedeeming ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
          {isRedeeming
            ? t('auto.components.status.bar.StatusBar.25d8bbde69', 'Using reset…')
            : t('auto.components.status.bar.StatusBar.e159fc1fd7', 'Reset now')}
        </DropdownMenuItem>
      ) : null}
      {weekCount > 0 ? (
        <DropdownMenuItem
          disabled={isRedeeming || !scope || zcode.status !== 'ok'}
          onSelect={(event) => {
            event.preventDefault()
            requestReset('WEEK')
          }}
        >
          {isRedeeming ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
          {t('auto.components.status.bar.StatusBar.zcode.useWeekCard', 'Use weekly reset')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
    </>
  )
}
