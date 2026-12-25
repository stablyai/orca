import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { AgentHealthCheckId, AgentHealthSnapshot } from '#shared/agent-accounts/agent-health'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'

function checkLabel(id: AgentHealthCheckId): string {
  switch (id) {
    case 'cli':
      return translate('auto.components.status.bar.AgentHealthRows.cli', 'CLI')
    case 'authentication':
      return translate(
        'auto.components.status.bar.AgentHealthRows.authentication',
        'Authentication'
      )
    case 'provider':
      return translate('auto.components.status.bar.AgentHealthRows.provider', 'Provider')
    case 'websocket':
      return translate('auto.components.status.bar.AgentHealthRows.websocket', 'WebSocket')
  }
}

function checkStatusLabel(status: AgentHealthSnapshot['checks'][number]['status']): string {
  switch (status) {
    case 'ok':
      return translate('auto.components.status.bar.AgentHealthRows.passed', 'Passed')
    case 'warning':
      return translate('auto.components.status.bar.AgentHealthRows.warning', 'Warning')
    case 'failed':
      return translate('auto.components.status.bar.AgentHealthRows.failed', 'Failed')
  }
}

function cliLabel(snapshot: AgentHealthSnapshot | null, pending: boolean): string {
  if (pending) {
    return translate('auto.components.status.bar.AgentHealthRows.checking', 'Checking')
  }
  switch (snapshot?.cliStatus) {
    case 'available':
      return translate('auto.components.status.bar.AgentHealthRows.available', 'Available')
    case 'unavailable':
      return translate('auto.components.status.bar.AgentHealthRows.unavailable', 'Unavailable')
    case 'unknown':
      return translate('auto.components.status.bar.AgentHealthRows.unknown', 'Unknown')
    default:
      return translate('auto.components.status.bar.AgentHealthRows.notChecked', 'Not checked')
  }
}

export function AgentHealthRows({
  snapshot,
  pending,
  mode,
  onCheck
}: {
  snapshot: AgentHealthSnapshot | null
  pending: boolean
  mode: StatusBarUsageMode
  onCheck: () => void
}): React.JSX.Element {
  return (
    <div className="mx-3.5 mb-1.5 rounded-md bg-secondary/60 px-2.5 py-2 text-xs text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <span>
          {checkLabel('cli')}: {cliLabel(snapshot, pending)}
          {snapshot?.version ? ` · v${snapshot.version}` : null}
        </span>
        <Button type="button" variant="outline" size="xs" disabled={pending} onClick={onCheck}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          {translate('auto.components.status.bar.AgentHealthRows.checkNow', 'Check')}
        </Button>
      </div>
      {mode === 'verbose' && snapshot?.checks.length ? (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
          {snapshot.checks
            .filter((check) => check.id !== 'cli')
            .map((check) => (
              <span key={check.id}>
                {checkLabel(check.id)}: {checkStatusLabel(check.status)}
              </span>
            ))}
        </div>
      ) : null}
    </div>
  )
}
