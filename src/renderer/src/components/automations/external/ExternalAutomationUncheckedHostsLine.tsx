import { useEffect, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { HostRemoveDialog } from '../../sidebar/host-lifecycle/HostRemoveDialog'
import { focusAutomationListFallback } from '../listing/use-automation-list-focus-recovery'
import {
  currentRemovableUncheckedHost,
  isRemovableUncheckedHost,
  type ExternalAutomationUncheckedSummary,
  type RemovableUncheckedHost
} from './external-automation-unchecked-hosts'

function uncheckedHostsTitle(summary: ExternalAutomationUncheckedSummary): string {
  const [only] = summary.hosts
  if (summary.hosts.length === 1) {
    return [summary.text, ...only.reasons].join('\n')
  }
  return [
    summary.text,
    ...summary.hosts.map((host) =>
      host.reasons.length > 0 ? `${host.label}: ${host.reasons.join('; ')}` : host.label
    )
  ].join('\n')
}

/**
 * Kept quiet on purpose: a failed probe is a fact to note, not an alert. Stays mounted while no host is unchecked so
 * an open Remove dialog closes deliberately and focus lands on a control that still exists.
 */
export function ExternalAutomationUncheckedHostsLine({
  summary,
  onRetry,
  focusFallbackRef
}: {
  summary: ExternalAutomationUncheckedSummary | null
  onRetry: () => void
  /** Takes focus when the line, or the ⋯ that opened the dialog, is gone. */
  focusFallbackRef: React.RefObject<HTMLElement | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [removeOpen, setRemoveOpen] = useState(false)
  // The dialog keeps rendering the host it opened for while it animates closed.
  const [dialogHost, setDialogHost] = useState<RemovableUncheckedHost | null>(null)
  const actionsRef = useRef<HTMLButtonElement>(null)
  const retryRef = useRef<HTMLButtonElement>(null)
  const focusWithinRef = useRef(false)

  const selected = currentRemovableUncheckedHost(summary, selectedKey)
  // A host that is gone, re-added or no longer removable must not keep (or later regain) an open dialog.
  if (selectedKey !== null && selected === null) {
    setSelectedKey(null)
    setRemoveOpen(false)
  }

  const removable = summary?.hosts.filter(isRemovableUncheckedHost) ?? []
  const hidden = summary === null
  const hasActions = removable.length > 0
  useEffect(() => {
    // Focus inside a control that just unmounted (the whole line, or ⋯ and its menu) would otherwise fall to the body.
    if (!focusWithinRef.current) {
      return
    }
    const lost = !document.activeElement || document.activeElement === document.body
    if (hidden) {
      focusWithinRef.current = false
      if (lost) {
        focusAutomationListFallback(focusFallbackRef.current)
      }
    } else if (!hasActions && lost) {
      retryRef.current?.focus()
    }
  }, [hidden, hasActions, focusFallbackRef])

  const nameEachHost = (summary?.hosts.length ?? 0) > 1

  return (
    <>
      <Collapse open={Boolean(summary)}>
        {summary ? (
          <div
            className="mb-1 flex h-7 min-w-0 items-center gap-2 text-xs text-muted-foreground"
            data-external-managers="unchecked"
            onFocus={() => {
              focusWithinRef.current = true
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                focusWithinRef.current = false
              }
            }}
          >
            <span className="min-w-0 truncate" title={uncheckedHostsTitle(summary)}>
              {summary.text}
            </span>
            <Button
              type="button"
              ref={retryRef}
              variant="link-quiet"
              size="inlineText"
              className="shrink-0"
              onClick={onRetry}
            >
              {t('auto.components.automations.externalScope.retryUncheckedHosts', 'Retry')}
            </Button>
            {hasActions ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    ref={actionsRef}
                    size="icon-toolbar"
                    className="ml-auto shrink-0"
                    aria-label={t(
                      'auto.components.automations.externalScope.uncheckedHostActions',
                      'Host actions'
                    )}
                  >
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-w-60">
                  {removable.map((host) => (
                    <DropdownMenuItem
                      key={host.key}
                      onSelect={() => {
                        setSelectedKey(host.key)
                        setDialogHost(host)
                        setRemoveOpen(true)
                      }}
                    >
                      <span className="min-w-0 truncate">
                        {nameEachHost
                          ? t(
                              'auto.components.automations.externalScope.removeNamedUncheckedHost',
                              'Remove {{host}}…',
                              { host: host.label }
                            )
                          : t(
                              'auto.components.automations.externalScope.removeUncheckedHost',
                              'Remove host…'
                            )}
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        ) : null}
      </Collapse>
      {dialogHost ? (
        <HostRemoveDialog
          // Remount per host so one host's dialog state never carries into another's.
          key={dialogHost.key}
          open={removeOpen && selected !== null}
          onOpenChange={(open) => {
            setRemoveOpen(open)
            if (!open) {
              setSelectedKey(null)
            }
          }}
          hostId={dialogHost.removal.hostId}
          label={dialogHost.label}
          target={dialogHost.removal.target}
          // This line may lag the server catalog; only main's atomic host check is safe here.
          allowWorkspaceCleanup={false}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            // ⋯ if it is still there, else this line's Retry, else the list's own fallback.
            const target = [actionsRef.current, retryRef.current].find(
              (control) => control?.isConnected
            )
            if (target) {
              target.focus()
            } else {
              focusAutomationListFallback(focusFallbackRef.current)
            }
          }}
        />
      ) : null}
    </>
  )
}
