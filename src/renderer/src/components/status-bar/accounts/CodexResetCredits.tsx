import { Loader2, RotateCcw } from 'lucide-react'
import React from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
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
import { withShortcutHint } from '@/lib/keyboard/with-shortcut-hint'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { RowActionGuard, stopRowKeyDown } from '../usage/UsageRefreshButton'

export type ResetConfirmationOption = {
  value: string
  label: string
  detail: string
}

export function CodexResetActionButton({
  resetCreditCount,
  isRedeemingReset,
  resetFailed = false,
  disabled = false,
  onReset,
  stopRowEvents = false,
  wrapTrigger,
  tooltip: customTooltip
}: {
  resetCreditCount: number
  isRedeemingReset: boolean
  resetFailed?: boolean
  disabled?: boolean
  onReset: () => void
  stopRowEvents?: boolean
  wrapTrigger?: (button: React.ReactElement) => React.ReactNode
  tooltip?: string
}): React.JSX.Element {
  const t = useTranslate()
  const label = isRedeemingReset
    ? t('auto.components.status.bar.StatusBar.25d8bbde69', 'Using reset…')
    : resetFailed
      ? t('auto.components.status.bar.StatusBar.retryReset', 'Retry')
      : t('auto.components.status.bar.StatusBar.e159fc1fd7', 'Use reset')
  const defaultTooltip = resetFailed
    ? t(
        'auto.components.status.bar.StatusBar.retryResetTooltip',
        "Reset didn't finish. Retry won't use a second credit"
      )
    : t(
        'auto.components.status.bar.StatusBar.useResetTooltip',
        'Uses 1 of {{count}} reset credits',
        { count: resetCreditCount, defaultValue_one: 'Uses 1 of {{count}} reset credit' }
      )
  const tooltip = stopRowEvents
    ? withShortcutHint(customTooltip ?? defaultTooltip, 'U')
    : (customTooltip ?? defaultTooltip)
  const button = (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={disabled || isRedeemingReset}
      data-usage-row-reset=""
      className="@max-[24rem]:size-5"
      aria-keyshortcuts={stopRowEvents ? 'u' : undefined}
      aria-label={label}
      onKeyDown={stopRowKeyDown(stopRowEvents)}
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
      ) : (
        <>
          <RotateCcw aria-hidden className="hidden size-3 @max-[24rem]:block" />
          <span className="@max-[24rem]:hidden">{label}</span>
        </>
      )}
    </Button>
  )
  const trigger = wrapTrigger ? (
    wrapTrigger(button)
  ) : stopRowEvents ? (
    <RowActionGuard enabled>{button}</RowActionGuard>
  ) : (
    button
  )
  return isRedeemingReset ? (
    <>{trigger}</>
  ) : (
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
  unsupportedRuntime,
  availableLabel,
  actionTooltip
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
  availableLabel?: string
  actionTooltip?: string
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
          : availableLabel ||
            t(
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
          tooltip={actionTooltip}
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
  hostLabel,
  title,
  description,
  options,
  selectedOption,
  onOptionChange,
  showSkipConfirm = true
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
  title?: string
  description?: string
  options?: readonly ResetConfirmationOption[]
  selectedOption?: string
  onOptionChange?: (value: string) => void
  showSkipConfirm?: boolean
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
            {title ?? t('auto.components.status.bar.StatusBar.972a1ff497', 'Reset Codex limit?')}
          </DialogTitle>
          <DialogDescription>
            {description ??
              (accountLabel && hostLabel
                ? t(
                    'auto.components.status.bar.StatusBar.confirmHostReset',
                    'This uses one Codex rate-limit reset credit for {{account}} on {{host}} and resets its current usage limit immediately.',
                    { account: accountLabel, host: hostLabel }
                  )
                : accountLabel
                  ? t(
                      'components.native-chat.usage.confirmReset',
                      'This uses one Codex rate-limit reset credit for {{account}} and resets its current usage limit immediately.',
                      { account: accountLabel }
                    )
                  : t(
                      'auto.components.status.bar.StatusBar.6d1042aa6f',
                      'This uses one Codex rate-limit reset credit for the active account and resets its current usage limit immediately.'
                    ))}
          </DialogDescription>
        </DialogHeader>
        {options && options.length > 1 && onOptionChange ? (
          <RadioGroup
            layout="rows"
            value={selectedOption ?? options[0].value}
            onValueChange={onOptionChange}
          >
            {options.map((option) => (
              <label
                key={option.value}
                className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-accent"
              >
                <RadioGroupItem value={option.value} />
                <span className="text-xs font-medium text-foreground">{option.label}</span>
                <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground">
                  {option.detail}
                </span>
              </label>
            ))}
          </RadioGroup>
        ) : null}
        {showSkipConfirm ? (
          <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-xs text-foreground/80 transition-colors hover:text-foreground">
            <Checkbox
              checked={skipFutureResetConfirm}
              onCheckedChange={(checked) => onSkipChange(checked === true)}
            />
            <span>{t('auto.components.status.bar.StatusBar.f077f586db', "Don't ask again")}</span>
          </label>
        ) : null}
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
