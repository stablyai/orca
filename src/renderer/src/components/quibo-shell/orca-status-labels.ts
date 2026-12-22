import type { ComponentProps } from 'react'
import type { Badge } from '@/components/ui/badge'
import type { Translate } from '@/i18n/use-translate'

type BadgeVariant = ComponentProps<typeof Badge>['variant']

// Params are plain strings: the engine may send values this build does not know, shown as-is.
export function getOrcaStatusLabel(status: string, t: Translate): string {
  switch (status) {
    case 'idle':
      return t('quibo.shell.orca.status.idle', 'Idle')
    case 'running':
      return t('quibo.shell.orca.status.running', 'Running')
    case 'paused':
      return t('quibo.shell.orca.status.paused', 'Paused')
    case 'error':
      return t('quibo.shell.orca.status.error', 'Error')
    case 'dispatched':
      return t('quibo.shell.orca.status.dispatched', 'Dispatched')
    case 'dry-run':
      return t('quibo.shell.orca.status.dryRun', 'Dry run')
    case 'blocked-quota':
      return t('quibo.shell.orca.status.blockedQuota', 'Blocked by quota')
    case 'never':
      return t('quibo.shell.orca.status.never', 'Never')
    default:
      return status
  }
}

export function getOrcaStatusBadgeVariant(status: string): BadgeVariant {
  switch (status) {
    case 'running':
    case 'dispatched':
      return 'success'
    case 'paused':
    case 'blocked-quota':
      return 'warning'
    case 'error':
      return 'destructive'
    default:
      return 'secondary'
  }
}

export function getOrcaTriggerLabel(trigger: string, t: Translate): string {
  switch (trigger) {
    case 'notion':
      return t('quibo.shell.orca.trigger.notion', 'Notion')
    case 'github':
      return t('quibo.shell.orca.trigger.github', 'GitHub')
    case 'webhook':
      return t('quibo.shell.orca.trigger.webhook', 'Webhook')
    case 'schedule':
      return t('quibo.shell.orca.trigger.schedule', 'Schedule')
    default:
      return trigger
  }
}
