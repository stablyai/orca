import React, { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { HostRemoveDialog } from '../../sidebar/host-lifecycle/HostRemoveDialog'
import {
  externalAutomationUncheckedReasons,
  externalAutomationUncheckedSummary,
  type ExternalAutomationUncheckedHost
} from './external-automation-unchecked-hosts'

/** One quiet line under the toolbar: the list may be incomplete, with Retry and a way to drop a dead host. */
export function ExternalAutomationUncheckedHostsLine({
  hosts,
  onRetry
}: {
  hosts: readonly ExternalAutomationUncheckedHost[]
  onRetry: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  // Kept after close so the dialog keeps its content through the exit animation.
  const [removeHost, setRemoveHost] = useState<ExternalAutomationUncheckedHost | null>(null)
  const [removeOpen, setRemoveOpen] = useState(false)
  const summary = externalAutomationUncheckedSummary(hosts, t)
  const removableHosts = hosts.filter((host) => host.removal !== null)
  const removal = removeHost?.removal ?? null

  return (
    <>
      {summary ? (
        <div
          className="flex h-7 min-w-0 items-center gap-2 text-xs text-muted-foreground"
          data-external-managers="unchecked"
        >
          <span className="min-w-0 truncate" title={externalAutomationUncheckedReasons(hosts)}>
            {summary}
          </span>
          <Button
            type="button"
            variant="link-muted"
            size="inlineText"
            className="font-normal"
            onClick={onRetry}
          >
            {t('auto.components.automations.externalScope.retry', 'Retry')}
          </Button>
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
              <DropdownMenuContent align="end">
                {removableHosts.map((host) => (
                  <DropdownMenuItem
                    key={host.key}
                    onSelect={() => {
                      setRemoveHost(host)
                      setRemoveOpen(true)
                    }}
                  >
                    {hosts.length === 1
                      ? t('auto.components.automations.externalScope.removeHost', 'Remove host…')
                      : t(
                          'auto.components.automations.externalScope.removeNamedHost',
                          'Remove {{hostLabel}}…',
                          { hostLabel: host.label }
                        )}
                  </DropdownMenuItem>
                ))}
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
          label={removeHost.label}
          target={removal.target}
        />
      ) : null}
    </>
  )
}
