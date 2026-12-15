import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SwarmMemberStatus,
  SwarmSystemAttentionKind,
  SwarmViewWorkstreamState
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'

export function SwarmStatusDot({ status }: { status: SwarmMemberStatus }): React.JSX.Element {
  if (status === 'working') {
    return (
      <span aria-hidden className="inline-block size-2 shrink-0 rounded-full bg-agent-working" />
    )
  }
  if (status === 'waiting') {
    return (
      <span aria-hidden className="inline-block size-2 shrink-0 rounded-full bg-status-success" />
    )
  }
  if (status === 'killed') {
    return <span aria-hidden className="inline-block size-2 shrink-0 rounded-full bg-destructive" />
  }
  return (
    <span aria-hidden className="inline-block size-2 shrink-0 rounded-full bg-muted-foreground" />
  )
}

export function SwarmMemberStateBadge({
  status
}: {
  status: SwarmMemberStatus
}): React.JSX.Element {
  const t = useTranslate()
  if (status === 'working') {
    return (
      <Badge variant="warning">
        <SwarmStatusDot status={status} />
        {t('components.native-chat.swarm.status.working', 'Working')}
      </Badge>
    )
  }
  if (status === 'waiting') {
    return (
      <Badge variant="success">
        <SwarmStatusDot status={status} />
        {t('components.native-chat.swarm.status.waiting', 'Waiting')}
      </Badge>
    )
  }
  if (status === 'killed') {
    return (
      <Badge variant="destructive">
        {t('components.native-chat.swarm.status.killed', 'Killed')}
      </Badge>
    )
  }
  return (
    <Badge variant="compactMuted">
      {t('components.native-chat.swarm.status.stopped', 'Stopped')}
    </Badge>
  )
}

export function SwarmRoleBadge({ role }: { role: string }): React.JSX.Element {
  const t = useTranslate()
  if (role === 'coordinator') {
    return (
      <Badge variant="secondary">
        {t('components.native-chat.swarm.role.coordinator', 'Coordinator')}
      </Badge>
    )
  }
  if (role === 'monitor') {
    return (
      <Badge variant="compactOutline">
        {t('components.native-chat.swarm.role.monitor', 'Monitor')}
      </Badge>
    )
  }
  if (role === 'narrator') {
    return (
      <Badge variant="compactOutline">
        {t('components.native-chat.swarm.role.narrator', 'Narrator')}
      </Badge>
    )
  }
  return <Badge variant="compactMuted">{role}</Badge>
}

export function SwarmAttentionBadge({
  kind
}: {
  kind: SwarmSystemAttentionKind
}): React.JSX.Element {
  const t = useTranslate()
  if (kind === 'error') {
    return (
      <Badge variant="destructive">
        {t('components.native-chat.swarm.attention.error', 'Error')}
      </Badge>
    )
  }
  if (kind === 'quota') {
    return (
      <Badge variant="warning">{t('components.native-chat.swarm.attention.quota', 'Quota')}</Badge>
    )
  }
  if (kind === 'approval') {
    return (
      <Badge variant="warning">
        {t('components.native-chat.swarm.attention.approval', 'Approval')}
      </Badge>
    )
  }
  return (
    <Badge variant="warning">{t('components.native-chat.swarm.attention.stuck', 'Stuck')}</Badge>
  )
}

export function SwarmWorkstreamStateBadge({
  state
}: {
  state: SwarmViewWorkstreamState
}): React.JSX.Element {
  const t = useTranslate()
  if (state === 'done') {
    return (
      <Badge variant="success">{t('components.native-chat.swarm.workstream.done', 'Done')}</Badge>
    )
  }
  if (state === 'failed') {
    return (
      <Badge variant="destructive">
        {t('components.native-chat.swarm.workstream.failed', 'Failed')}
      </Badge>
    )
  }
  if (state === 'blocked') {
    return (
      <Badge variant="warning">
        {t('components.native-chat.swarm.workstream.blocked', 'Blocked')}
      </Badge>
    )
  }
  if (state === 'review') {
    return (
      <Badge variant="compactOutline">
        {t('components.native-chat.swarm.workstream.review', 'Review')}
      </Badge>
    )
  }
  if (state === 'active') {
    return (
      <Badge variant="warning">
        {t('components.native-chat.swarm.workstream.active', 'Active')}
      </Badge>
    )
  }
  return (
    <Badge variant="compactMuted">
      {t('components.native-chat.swarm.workstream.queued', 'Queued')}
    </Badge>
  )
}
