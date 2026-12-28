import type { HeavyCommandQueueStatus } from '../../../../shared/host-workloads/heavy-command-types'
import { Button } from '../ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function HeavyCommandQueueView({
  status,
  busy,
  onControl
}: {
  status: HeavyCommandQueueStatus
  busy: boolean
  onControl: (id: string, action: 'bypass' | 'cancel') => void
}): React.JSX.Element {
  const t = useTranslate()
  const reasons = {
    capacity: t('heavyCommands.wait.capacity', 'Waiting for a command to finish'),
    memory: t('heavyCommands.wait.memory', 'Waiting for available memory'),
    swap: t('heavyCommands.wait.swap', 'Waiting for memory pressure to ease'),
    disk: t('heavyCommands.wait.disk', 'Waiting for free disk space'),
    unavailable: t('heavyCommands.wait.unavailable', 'Waiting for host resource information')
  }
  const states = {
    queued: t('heavyCommands.state.queued', 'Queued'),
    starting: t('heavyCommands.state.starting', 'Starting'),
    running: t('heavyCommands.state.running', 'Running'),
    bypassed: t('heavyCommands.state.bypassed', 'Outside queue')
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground" role="status">
        {t('heavyCommands.summary', '{{used}} of {{limit}} slots occupied · {{queued}} queued', {
          used: status.occupiedSlots,
          limit: status.policy.maxConcurrent,
          queued: status.queuedCount
        })}
        {!status.policy.enabled ? ` · ${t('heavyCommands.off', 'Queue disabled')}` : null}
      </p>
      {status.queuedCount > 0 && status.waitReason ? (
        <p className="text-xs text-muted-foreground">{reasons[status.waitReason]}</p>
      ) : null}
      {status.jobs.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('heavyCommands.empty', 'No managed heavy commands on this host.')}
        </p>
      ) : null}
      <ul className="max-h-56 space-y-2 overflow-y-auto scrollbar-sleek">
        {status.jobs.map((job) => (
          <li key={job.id} className="flex min-w-0 items-center gap-2 text-xs">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{job.label}</p>
              <p className="truncate text-muted-foreground">
                {job.cwd.replaceAll('\\', '/').split('/').at(-1)}
                {job.terminalHandle || job.agentSessionId
                  ? ` · ${job.terminalHandle ?? job.agentSessionId?.slice(0, 8)}`
                  : ''}
              </p>
              <p className="text-muted-foreground">
                {states[job.state]}
                {job.position === null ? '' : ` · #${job.position}`}
              </p>
            </div>
            {job.state === 'queued' ? (
              <>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => onControl(job.id, 'bypass')}
                >
                  {t('heavyCommands.bypass', 'Run outside queue')}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => onControl(job.id, 'cancel')}
                >
                  {t('heavyCommands.cancel', 'Cancel')}
                </Button>
              </>
            ) : job.state === 'running' || job.state === 'starting' ? (
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => onControl(job.id, 'bypass')}
              >
                {t('heavyCommands.release', 'Release slot')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
