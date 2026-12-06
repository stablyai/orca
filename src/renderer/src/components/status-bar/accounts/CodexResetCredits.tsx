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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { rowActionStopProps } from '../usage/UsageRefreshButton'

export function CodexResetActionButton({
  resetCreditCount,
  isRedeemingReset,
  resetFailed = false,
  disabled = false,
  onReset,
  stopRowEvents = false,
  wrapTrigger
}: {
  resetCreditCount: number
  isRedeemingReset: boolean
  resetFailed?: boolean
  disabled?: boolean
  onReset: () => void
  stopRowEvents?: boolean
  wrapTrigger?: (button: React.ReactElement) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const label = isRedeemingReset
    ? t('auto.components.status.bar.StatusBar.25d8bbde69', 'Using reset…')
    : resetFailed
      ? t('auto.components.status.bar.StatusBar.retryReset', 'Retry')
      : t('auto.components.status.bar.StatusBar.e159fc1fd7', 'Use reset')
  const tooltip = resetFailed
    ? t(
        'auto.components.status.bar.StatusBar.retryResetTooltip',
        "Reset didn't finish. Retry won't use a second credit"
      )
    : t(
        'auto.components.status.bar.StatusBar.useResetTooltip',
        'Uses 1 of {{count}} reset credits',
        { count: resetCreditCount, defaultValue_one: 'Uses 1 of {{count}} reset credit' }
      )
  const stopProps = rowActionStopProps(stopRowEvents)
  const button = (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={disabled || isRedeemingReset}
      onKeyDown={stopProps.onKeyDown}
      onClick={(event) => {
        if (stopRowEvents) {
          event.preventDefault()
          event.stopPropagation()
        }
        onReset()
      }}
    >
      {isRedeemingReset ? (
        <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
      ) : null}
      {label}
    </Button>
  )
  const wrappedButton = stopRowEvents ? (
    <span
      className="inline-flex shrink-0"
      onPointerDown={stopProps.onPointerDown}
      onPointerUp={stopProps.onPointerUp}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {button}
    </span>
  ) : (
    button
  )
  const trigger = wrapTrigger ? wrapTrigger(button) : wrappedButton
  if (isRedeemingReset) {
    return <>{trigger}</>
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

export function CodexResetCredits({
  resetCreditCount,
  resetCreditExpiry,
  canRedeemReset,
  isRedeemingReset,
  resetFailed = false,
  disabled = false,
  onReset,
  renderAction,
  unsupportedRuntime
}: {
  resetCreditCount: number
  resetCreditExpiry: string | null
  canRedeemReset: boolean
  isRedeemingReset: boolean
  resetFailed?: boolean
  disabled?: boolean
  onReset: () => void
  renderAction?: (action: React.ReactElement) => React.ReactNode
  unsupportedRuntime?: 'wsl'
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0 text-2xs text-muted-foreground">
        {unsupportedRuntime === 'wsl'
          ? t(
              'auto.components.status.bar.StatusBar.rateLimitResetsUnsupportedWsl',
              '{{count}} resets available · not in WSL yet',
              {
                count: resetCreditCount,
                defaultValue_one: '{{count}} reset available · not in WSL yet'
              }
            )
          : t(
              'auto.components.status.bar.StatusBar.rateLimitResetsAvailable',
              '{{count}} rate-limit resets available',
              {
                count: resetCreditCount,
                defaultValue_one: '{{count}} rate-limit reset available'
              }
            )}
        {resetCreditExpiry ? <div>{resetCreditExpiry}</div> : null}
      </div>
      {canRedeemReset ? (
        <CodexResetActionButton
          resetCreditCount={resetCreditCount}
          isRedeemingReset={isRedeemingReset}
          resetFailed={resetFailed}
          disabled={disabled}
          onReset={onReset}
          wrapTrigger={renderAction}
        />
      ) : null}
    </div>
  )
}

export function CodexResetConfirmation({
  open,
  onOpenChange,
  skipFutureResetConfirm,
  onSkipChange,
  isRedeemingReset,
  onConfirm,
  accountLabel,
  hostLabel
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  skipFutureResetConfirm: boolean
  onSkipChange: (skip: boolean) => void
  isRedeemingReset: boolean
  onConfirm: () => void | Promise<void>
  accountLabel?: string
  /** The remote host that owns the account, named so a reset can't be mistaken for this device's. */
  hostLabel?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Why: it opens from inside the account switcher menu (z-[70]), which stays open beneath it. */}
      <DialogContent
        className="z-[80] sm:max-w-[420px]"
        overlayClassName="z-[80]"
        initialFocus="cancel"
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.status.bar.StatusBar.972a1ff497', 'Reset Codex limits?')}
          </DialogTitle>
          <DialogDescription>
            {accountLabel && hostLabel
              ? t(
                  'auto.components.status.bar.StatusBar.confirmHostReset',
                  'This uses one Codex rate-limit reset credit for {{account}} on {{host}} and resets any eligible usage windows immediately.',
                  { account: accountLabel, host: hostLabel }
                )
              : accountLabel
                ? t(
                    'components.native-chat.usage.confirmReset',
                    'This uses one Codex rate-limit reset credit for {{account}} and resets any eligible usage windows immediately.',
                    { account: accountLabel }
                  )
                : t(
                    'auto.components.status.bar.StatusBar.6d1042aa6f',
                    'This uses one Codex rate-limit reset credit for the active account and resets any eligible usage windows immediately.'
                  )}
          </DialogDescription>
        </DialogHeader>
        <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-xs text-foreground/80 transition-colors hover:text-foreground">
          <Checkbox
            checked={skipFutureResetConfirm}
            onCheckedChange={(checked) => onSkipChange(checked === true)}
          />
          <span>{t('auto.components.status.bar.StatusBar.f077f586db', "Don't ask again")}</span>
        </label>
        <DialogFooter>
          <Button variant="ghost" data-dialog-cancel="" onClick={() => onOpenChange(false)}>
            {t('auto.components.status.bar.StatusBar.c0e972d726', 'Cancel')}
          </Button>
          <Button onClick={() => void onConfirm()} disabled={isRedeemingReset}>
            {isRedeemingReset ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RotateCcw className="size-4" />
            )}
            {isRedeemingReset
              ? t('auto.components.status.bar.StatusBar.25d8bbde69', 'Using reset…')
              : t('auto.components.status.bar.StatusBar.e159fc1fd7', 'Use reset')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
