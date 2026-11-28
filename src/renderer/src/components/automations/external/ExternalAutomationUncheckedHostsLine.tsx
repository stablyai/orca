import React, { useEffect, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { HostRemoveDialog } from '../../sidebar/host-lifecycle/HostRemoveDialog'
import {
  externalAutomationUncheckedHostLabel,
  externalAutomationUncheckedReasons,
  externalAutomationUncheckedSummary,
  type ExternalAutomationUncheckedHost
} from './external-automation-unchecked-hosts'

/** Focus the first control in the wrapper, as the list's own focus recovery does. */
function focusFallback(fallback: HTMLElement | null): void {
  const focusable = fallback?.querySelector<HTMLElement>('button, [tabindex]:not([tabindex="-1"])')
  ;(focusable ?? fallback)?.focus()
}

export type ExternalAutomationUncheckedState = {
  hosts: readonly ExternalAutomationUncheckedHost[]
  retrying: boolean
  onRetry: () => void
}

/** One quiet line under the toolbar: the list may be incomplete, with Retry and a way to drop a dead host. */
export function ExternalAutomationUncheckedHostsLine({
  hosts,
  retrying,
  onRetry,
  focusFallbackRef
}: ExternalAutomationUncheckedState & {
  /** Takes focus when a retry clears the line while focus was in it. */
  focusFallbackRef: React.RefObject<HTMLElement | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const lineRef = useRef<HTMLDivElement>(null)
  const focusWithinRef = useRef(false)
  // Kept after close so the dialog keeps its content through the exit animation.
  const [removeHost, setRemoveHost] = useState<ExternalAutomationUncheckedHost | null>(null)
  const [removeOpen, setRemoveOpen] = useState(false)
  const summary = externalAutomationUncheckedSummary(hosts, t)
  const reasons = externalAutomationUncheckedReasons(hosts, t)
  const removableHosts = hosts.filter((host) => host.removal !== null)
  const removal = removeHost?.removal ?? null
  // The dialog acts only while its host still failed and is still removable the same way.
  const removeStillEligible =
    removal !== null &&
    removableHosts.some(
      (host) =>
        host.key === removeHost?.key &&
        host.removal?.hostId === removal.hostId &&
        host.removal.target.kind === removal.target.kind
    )

  // Adjust during render, not in an effect: a host that later qualifies again must not reopen it.
  if (removeOpen && !removeStillEligible) {
    setRemoveOpen(false)
  }

  // Removing a focused node drops focus to <body> without a blur, so repair it here.
  useEffect(() => {
    if (summary !== null || !focusWithinRef.current) {
      return
    }
    focusWithinRef.current = false
    if (document.activeElement === document.body || document.activeElement === null) {
      focusFallback(focusFallbackRef.current)
    }
  }, [summary, focusFallbackRef])

  const retryButton = (
    <Button
      type="button"
      variant="link-muted"
      size="inlineText"
      // aria-disabled keeps focus on the button while the check runs.
      aria-disabled={retrying}
      onClick={() => {
        if (!retrying) {
          onRetry()
        }
      }}
    >
      {retrying
        ? t('auto.components.automations.externalScope.checking', 'Checking…')
        : t('auto.components.automations.externalScope.retry', 'Retry')}
    </Button>
  )

  return (
    <>
      {summary ? (
        <div
          ref={lineRef}
          className="flex h-7 min-w-0 items-center gap-2 text-xs text-muted-foreground"
          data-external-managers="unchecked"
          aria-busy={retrying}
          onFocus={() => {
            focusWithinRef.current = true
          }}
          onBlur={(event) => {
            focusWithinRef.current = lineRef.current?.contains(event.relatedTarget) ?? false
          }}
        >
          <span className="min-w-0 truncate" title={reasons}>
            {summary}
          </span>
          {reasons ? (
            // Keyboard users reach the reason through Retry, the line's first stop.
            <Tooltip>
              <TooltipTrigger asChild>{retryButton}</TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-80 whitespace-pre-line">
                {reasons}
              </TooltipContent>
            </Tooltip>
          ) : (
            retryButton
          )}
          {removableHosts.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-toolbar"
                  className="ms-auto"
                  aria-label={t(
                    'auto.components.automations.externalScope.uncheckedHostActions',
                    'Host actions'
                  )}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-w-72">
                {removableHosts.map((host) => {
                  const label =
                    hosts.length === 1
                      ? t('auto.components.automations.externalScope.removeHost', 'Remove host…')
                      : t(
                          'auto.components.automations.externalScope.removeNamedHost',
                          'Remove {{hostLabel}}…',
                          { hostLabel: externalAutomationUncheckedHostLabel(host, t) }
                        )
                  return (
                    <DropdownMenuItem
                      key={host.key}
                      title={label}
                      onSelect={() => {
                        setRemoveHost(host)
                        setRemoveOpen(true)
                      }}
                    >
                      <span className="min-w-0 truncate">{label}</span>
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      ) : null}
      {removeHost && removal ? (
        <HostRemoveDialog
          open={removeOpen}
          onOpenChange={setRemoveOpen}
          hostId={removal.hostId}
          label={externalAutomationUncheckedHostLabel(removeHost, t)}
          target={removal.target}
        />
      ) : null}
    </>
  )
}
