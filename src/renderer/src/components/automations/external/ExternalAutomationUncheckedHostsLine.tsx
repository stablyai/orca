import { useRef, useState } from 'react'
import { MoreHorizontal, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { HostRemoveDialog } from '../../sidebar/host-lifecycle/HostRemoveDialog'
import type {
  ExternalAutomationUncheckedHost,
  ExternalAutomationUncheckedSummary
} from './external-automation-unchecked-hosts'

type RemovableHost = ExternalAutomationUncheckedHost & {
  removal: NonNullable<ExternalAutomationUncheckedHost['removal']>
}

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

/** Kept quiet on purpose: a failed probe is a fact to note, not an alert. */
export function ExternalAutomationUncheckedHostsLine({
  summary,
  onRetry
}: {
  summary: ExternalAutomationUncheckedSummary
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [removeHost, setRemoveHost] = useState<RemovableHost | null>(null)
  const [removeOpen, setRemoveOpen] = useState(false)
  const actionsRef = useRef<HTMLButtonElement>(null)
  const removable = summary.hosts.filter((host): host is RemovableHost => host.removal !== null)
  const nameEachHost = summary.hosts.length > 1

  return (
    <div
      className="flex h-7 min-w-0 items-center gap-2 text-xs text-muted-foreground"
      data-external-managers="unchecked"
    >
      <span className="min-w-0 truncate" title={uncheckedHostsTitle(summary)}>
        {summary.text}
      </span>
      <Button
        type="button"
        variant="link-muted-quiet"
        size="inlineText"
        className="shrink-0"
        onClick={onRetry}
      >
        {t('auto.components.automations.externalScope.retryUncheckedHosts', 'Retry')}
      </Button>
      {removable.length > 0 ? (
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
          <DropdownMenuContent align="end" className="max-w-72">
            {removable.map((host) => (
              <DropdownMenuItem
                key={host.key}
                variant="destructive"
                onSelect={() => {
                  setRemoveHost(host)
                  setRemoveOpen(true)
                }}
              >
                <Trash2 className="size-3.5" />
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
      {removeHost ? (
        <HostRemoveDialog
          // Remount per host so one host's dialog state never carries into another's.
          key={removeHost.key}
          open={removeOpen}
          onOpenChange={setRemoveOpen}
          hostId={removeHost.removal.hostId}
          label={removeHost.label}
          target={removeHost.removal.target}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            actionsRef.current?.focus()
          }}
        />
      ) : null}
    </div>
  )
}
