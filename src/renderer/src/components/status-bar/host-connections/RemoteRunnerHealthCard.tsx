import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import { deriveRunnerHealth } from './runner-health'
import { useRuntimeHostResources } from './use-runtime-host-resources'

const RUNNER_HEALTH_POLL_MS = 10_000

/** Health of the runner behind one SSH target; `environmentId` is null without a managed server. */
export function RemoteRunnerHealthCard({
  sshTargetId,
  environmentId,
  open
}: {
  sshTargetId: string
  environmentId: string | null
  open: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { result } = useRuntimeHostResources(open, environmentId, RUNNER_HEALTH_POLL_MS)
  const snapshot = result?.status === 'sampled' ? result.snapshot : null
  const health = deriveRunnerHealth(snapshot)
  const unavailable = t('auto.components.status.bar.runnerHealth.unavailable', 'Unavailable')
  const title = t('auto.components.status.bar.runnerHealth.title', 'Runner health')

  if (!snapshot) {
    const reason = !environmentId
      ? t('auto.components.status.bar.runnerHealth.noServer', 'Unavailable (no managed server)')
      : result === null
        ? t('auto.components.status.bar.runnerHealth.checking', 'Checking...')
        : result.status === 'update-required'
          ? t(
              'auto.components.status.bar.runnerHealth.update',
              'Unavailable (server update required)'
            )
          : unavailable
    return (
      <div className="px-2 pb-1.5 text-[10px] text-muted-foreground" data-ssh-target={sshTargetId}>
        {title}: {reason}
      </div>
    )
  }

  const rows: { label: string; value: string | null; warning?: boolean }[] = [
    {
      label: t('auto.components.status.bar.runnerHealth.cpu', 'CPU load'),
      value: health.cpuLoadPercent === null ? null : `${Math.round(health.cpuLoadPercent)}%`
    },
    {
      label: t('auto.components.status.bar.runnerHealth.ram', 'RAM'),
      value: health.ram
        ? `${formatBytes(health.ram.usedBytes)} / ${formatBytes(health.ram.ceilingBytes)}`
        : null,
      warning: health.ram?.high
    },
    {
      label: t('auto.components.status.bar.runnerHealth.disk', 'Disk free'),
      value: health.disk ? formatBytes(health.disk.freeBytes) : null,
      warning: health.disk?.low
    },
    {
      label: t('auto.components.status.bar.runnerHealth.workers', 'Active workers'),
      value: health.activeWorkers === null ? null : String(health.activeWorkers)
    },
    {
      label: t('auto.components.status.bar.runnerHealth.daemon', 'Daemon'),
      value:
        health.daemonMemoryBytes === null
          ? null
          : `${t('auto.components.status.bar.runnerHealth.running', 'Running')} (${formatBytes(health.daemonMemoryBytes)})`
    }
  ]

  return (
    <div className="px-2 pb-1.5 text-[10px]" data-ssh-target={sshTargetId}>
      <div className="font-medium text-muted-foreground">{title}</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2">
        {rows.map((row) => (
          <React.Fragment key={row.label}>
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd
              className={cn(
                'text-right tabular-nums',
                row.warning && 'font-medium text-status-warning-text',
                row.value === null && 'text-muted-foreground'
              )}
            >
              {row.value ?? unavailable}
              {row.warning
                ? ` - ${t('auto.components.status.bar.runnerHealth.attention', 'needs attention')}`
                : null}
            </dd>
          </React.Fragment>
        ))}
      </dl>
    </div>
  )
}
