import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Play, UserX } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { sanitizeSignInDiagnostic } from '../../../../../shared/native-chat/sign-in/native-chat-sign-in-diagnostics'
import type {
  SignInSendDisabledReason,
  SignInSendTarget
} from '../../../../../shared/native-chat/sign-in/native-chat-sign-in-state'
import { NativeChatDockJoinedCardFrame } from '../pane/dock/native-chat-dock-joined-card'
import {
  UsageLimitMoreMenu,
  type UsageLimitMoreItem
} from '../usage/NativeChatUsageLimitRowControls'
import {
  nativeChatFinishSignInCardTitle,
  nativeChatNotSignedInCardTitle,
  nativeChatSignedInCardTitle,
  type NativeChatSignInButton
} from './native-chat-sign-in-notice'

/** Card inner width (px) at or below which secondary Send moves into More so the title never truncates. */
const NARROW_SECONDARY_SEND_MAX_WIDTH = 360

export type NativeChatSignInCardState = 'signedOut' | 'unconfirmed' | 'signedIn'

export type NativeChatSignInCardProps = {
  agentName: string
  /** Runtime PR 3a produces only `'signedOut'` or `'unconfirmed'`; `'signedIn'` is fixture-only until PR 3b. */
  state: NativeChatSignInCardState
  /** Primary Sign in button (shown in `signedOut` and `unconfirmed`). */
  signInButton: NativeChatSignInButton | null
  /** Inline muted subline for Pi/OMP `/login` step; wraps below title at <=360px card inner width. */
  slashCommandStep?: string
  /** Explicit live Send/Retry target (launch failure or FIFO-head returned card); null omits Send. */
  sendTarget?: SignInSendTarget | null
  /** Fires `submits.retryLaunch()` or `submits.queuedMessages.steer(messageId)`. */
  onSendTarget?: () => void
  /** Raw provider/host diagnostic; sanitized once for both Show details and Copy error. */
  diagnostic?: unknown
  /** Known account identifiers (length >= 4) scrubbed from diagnostics. */
  knownIdentifiers?: readonly string[]
  /** True while the card is fading out (disables controls and closes portalled More menu). */
  closing?: boolean
  /** Suppresses Radix close autofocus during synchronous swaps. */
  suppressCloseAutoFocus?: boolean
  /** Stamps the portalled More menu with this pane's joined-card instance id. */
  portalOwnerId?: string
  /** Exposes the primary action button element for focus transfer on swaps. */
  primaryActionRef?: React.RefObject<HTMLButtonElement | null>
  /** Fixture helper: starts with redacted Details expanded. */
  defaultDetailsOpen?: boolean
}

function SendTargetButton({
  variant,
  disabled,
  disabledReasonText,
  label,
  accessibleLabel,
  tooltip,
  showPlayIcon,
  className,
  buttonRef,
  onClick
}: {
  variant: 'primary' | 'secondary'
  disabled: boolean
  disabledReasonText?: string
  label: string
  accessibleLabel: string
  tooltip: string
  showPlayIcon: boolean
  className?: string
  buttonRef?: React.RefObject<HTMLButtonElement | null>
  onClick?: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={buttonRef}
          type="button"
          size="xs"
          variant={variant === 'primary' ? 'default' : 'secondary'}
          aria-label={accessibleLabel}
          aria-disabled={disabled || undefined}
          aria-description={disabledReasonText}
          className={cn('shrink-0', className)}
          onClick={disabled ? undefined : onClick}
        >
          {showPlayIcon ? <Play aria-hidden className="size-2.5 fill-current" /> : null}
          {label}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

function translateSendDisabledReason(
  reason: SignInSendDisabledReason | null | undefined,
  t: ReturnType<typeof useTranslate>
): string | undefined {
  if (!reason) {
    return undefined
  }
  switch (reason.kind) {
    case 'blocked':
      return reason.text
    case 'stopping':
      return t('components.native-chat.signInCard.disabledStopping', 'Stopping…')
    case 'starting':
      return t('components.native-chat.signInCard.disabledStarting', 'Starting…')
    case 'sending':
      return t('components.native-chat.signInCard.disabledSending', 'Sending…')
  }
}

/**
 * Joined dock card for sign-in recovery (`signedOut`, `unconfirmed`, and presentational `signedIn`).
 * Uses `NativeChatDockJoinedCardFrame` (`rounded-t-xl`) so edges and alignment match the usage-limit card.
 */
export function NativeChatSignInCard({
  agentName,
  state,
  signInButton,
  slashCommandStep,
  sendTarget = null,
  onSendTarget,
  diagnostic,
  knownIdentifiers,
  closing = false,
  suppressCloseAutoFocus = false,
  portalOwnerId,
  primaryActionRef,
  defaultDetailsOpen = false
}: NativeChatSignInCardProps): React.JSX.Element {
  const t = useTranslate()
  const [detailsOpen, setDetailsOpen] = useState(defaultDetailsOpen)
  const [narrowForSecondarySend, setNarrowForSecondarySend] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)

  // Measure the card frame directly so portalled More items never rely on an unreachable @container.
  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el) {
      return undefined
    }
    const update = (): void => {
      const width = el.clientWidth
      if (width > 0) {
        setNarrowForSecondarySend(width <= NARROW_SECONDARY_SEND_MAX_WIDTH)
      }
    }
    update()
    if (typeof ResizeObserver !== 'function') {
      return undefined
    }
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const sanitizedDiagnostic = useMemo(
    () =>
      diagnostic !== undefined && diagnostic !== null
        ? sanitizeSignInDiagnostic(diagnostic, { knownIdentifiers })
        : '',
    [diagnostic, knownIdentifiers]
  )
  const hasDiagnostic = sanitizedDiagnostic.length > 0

  const isSignedIn = state === 'signedIn'
  const isUnconfirmed = state === 'unconfirmed'
  const title = isSignedIn
    ? nativeChatSignedInCardTitle(agentName, t)
    : isUnconfirmed
      ? nativeChatFinishSignInCardTitle(agentName, t)
      : nativeChatNotSignedInCardTitle(agentName, t)

  const sendIsRetry = sendTarget?.kind === 'retryLaunch' && !sendTarget.hasFirstMessage
  const sendLabel = sendIsRetry
    ? t('auto.components.native.chat.NativeChatLaunchRetry.retry', 'Retry')
    : t('components.native-chat.signInCard.send', 'Send')
  const sendAccessibleLabel =
    sendTarget?.kind === 'retryLaunch'
      ? sendTarget.hasFirstMessage
        ? t('components.native-chat.signInCard.sendRetryFailedStart', 'Send — retry failed start')
        : t('components.native-chat.signInCard.retryFailedStart', 'Retry failed start')
      : t('components.native-chat.signInCard.sendHeldMessage', 'Send held message')
  const sendDisabledReasonText = translateSendDisabledReason(sendTarget?.disabledReason, t)
  const sendTooltip = sendDisabledReasonText ?? sendAccessibleLabel
  const sendDisabled = closing || !onSendTarget || Boolean(sendTarget?.disabled)

  const copyDiagnostic = useCallback(async () => {
    if (!hasDiagnostic) {
      return
    }
    try {
      await (typeof window.api?.ui?.writeClipboardText === 'function'
        ? window.api.ui.writeClipboardText(sanitizedDiagnostic)
        : navigator.clipboard.writeText(sanitizedDiagnostic))
    } catch {
      toast.error(
        t('components.native-chat.usageLimitActions.copyFailed', "Couldn't copy the error.")
      )
    }
  }, [hasDiagnostic, sanitizedDiagnostic, t])

  const moreItems = useMemo<UsageLimitMoreItem[]>(() => {
    const items: UsageLimitMoreItem[] = []
    // At <=360px card inner width in unconfirmed state, secondary Send moves into More so the title never truncates.
    if (isUnconfirmed && sendTarget && narrowForSecondarySend) {
      items.push({
        key: 'send-narrow',
        label: sendAccessibleLabel,
        disabled: sendDisabled,
        onSelect: () => {
          if (!sendDisabled) {
            onSendTarget?.()
          }
        }
      })
    }
    if (hasDiagnostic) {
      items.push(
        {
          key: 'details',
          label: detailsOpen
            ? t('components.native-chat.signInCard.hideDetails', 'Hide details')
            : t('components.native-chat.usageLimitActions.showDetails', 'Show details'),
          disabled: closing,
          onSelect: () => setDetailsOpen((open) => !open)
        },
        {
          key: 'copy',
          label: t('components.native-chat.notices.copyError', 'Copy error'),
          disabled: closing,
          onSelect: () => void copyDiagnostic()
        }
      )
    }
    return items
  }, [
    isUnconfirmed,
    sendTarget,
    narrowForSecondarySend,
    sendAccessibleLabel,
    sendDisabled,
    onSendTarget,
    hasDiagnostic,
    detailsOpen,
    closing,
    copyDiagnostic,
    t
  ])

  const showSignInButton = !isSignedIn && signInButton !== null
  const showPrimarySend = isSignedIn && sendTarget !== null
  const showSecondarySend = isUnconfirmed && sendTarget !== null && !narrowForSecondarySend
  const showMoreMenu = moreItems.length > 0

  return (
    <NativeChatDockJoinedCardFrame
      ref={cardRef}
      data-native-chat-sign-in-card=""
      data-sign-in-state={state}
    >
      <div className="flex min-h-8 min-w-0 items-center gap-2 py-[5px] pl-3.5 pr-2.5">
        {isSignedIn ? (
          <Check aria-hidden className="size-3.5 shrink-0 text-status-success" />
        ) : (
          <UserX aria-hidden className="size-3.5 shrink-0 text-status-warning-text" />
        )}
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 leading-tight @max-[360px]:flex-col @max-[360px]:items-start">
          <span className="max-w-full truncate font-semibold text-chat-foreground">{title}</span>
          {!isSignedIn && slashCommandStep ? (
            <span className="min-w-0 max-w-full text-chat-foreground-faint">
              {slashCommandStep}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {showSecondarySend ? (
            <SendTargetButton
              variant="secondary"
              disabled={sendDisabled}
              disabledReasonText={sendDisabledReasonText}
              label={sendLabel}
              accessibleLabel={sendAccessibleLabel}
              tooltip={sendTooltip}
              showPlayIcon={false}
              onClick={onSendTarget}
            />
          ) : null}
          {showPrimarySend ? (
            <SendTargetButton
              variant="primary"
              disabled={sendDisabled}
              disabledReasonText={sendDisabledReasonText}
              label={sendLabel}
              accessibleLabel={sendAccessibleLabel}
              tooltip={sendTooltip}
              showPlayIcon={!sendIsRetry}
              buttonRef={primaryActionRef}
              onClick={onSendTarget}
            />
          ) : null}
          {showSignInButton ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  ref={primaryActionRef}
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={closing || signInButton.busy}
                  aria-description={signInButton.description}
                  className="shrink-0"
                  onClick={closing ? undefined : signInButton.onClick}
                >
                  {signInButton.busy ? <LoadingSpinner className="size-3" /> : null}
                  {signInButton.label}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {signInButton.description}
              </TooltipContent>
            </Tooltip>
          ) : null}
          {showMoreMenu ? (
            <UsageLimitMoreMenu
              triggerRef={moreRef}
              items={moreItems}
              closing={closing}
              suppressCloseAutoFocus={suppressCloseAutoFocus}
              portalOwnerId={portalOwnerId}
            />
          ) : null}
        </div>
      </div>
      {detailsOpen && hasDiagnostic ? (
        <div data-native-chat-sign-in-details="" className="border-t border-border/60 px-3.5 py-2">
          <pre className="scrollbar-sleek max-h-28 select-text overflow-auto whitespace-pre-wrap break-words font-mono text-2xs text-chat-foreground-faint">
            {sanitizedDiagnostic}
          </pre>
        </div>
      ) : null}
    </NativeChatDockJoinedCardFrame>
  )
}
