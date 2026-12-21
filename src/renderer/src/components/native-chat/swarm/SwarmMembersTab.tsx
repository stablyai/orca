import { useMemo } from 'react'
import { AlertTriangle, AtSign, FolderOpen, GitBranch, Terminal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SwarmMember,
  SwarmSnapshot
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import {
  isCoordinatorMember,
  isRoleWorkerMember,
  memberRoleDisplay,
  sortSwarmMembers
} from './swarm-board-model'
import { SwarmMemberStateBadge, SwarmRoleBadge } from './SwarmMemberStatusBadge'

type SwarmMembersTabProps = {
  snapshot: SwarmSnapshot
  onOpenMember: (member: SwarmMember) => void
  onInsertMention?: (mentionText: string) => void
  onOpenWorkspacePath?: (workspacePath: string) => void
}

function MemberRow({
  member,
  onOpenMember,
  onInsertMention,
  onOpenWorkspacePath
}: {
  member: SwarmMember
  onOpenMember: (member: SwarmMember) => void
  onInsertMention?: (mentionText: string) => void
  onOpenWorkspacePath?: (workspacePath: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const role = memberRoleDisplay(member)

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="inlineChip"
              onClick={() => onOpenMember(member)}
            >
              <span className="font-semibold text-foreground">{member.name}</span>
            </Button>
            <SwarmMemberStateBadge status={member.status} />
            {role ? <SwarmRoleBadge role={role} /> : null}
            {member.unread > 0 ? (
              <Badge variant="compactOutline">
                {t('components.native-chat.swarm.unreadBadge', '{{count}} unread', {
                  count: member.unread
                })}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-2xs text-muted-foreground tabular-nums">
            {member.model ? <span className="font-mono">{member.model}</span> : null}
            {member.wakeMode ? (
              <span>
                {t('components.native-chat.swarm.members.wakeMode', 'wake: {{mode}}', {
                  mode: member.wakeMode
                })}
              </span>
            ) : null}
            <span>
              {t('components.native-chat.swarm.members.postsCount', '{{count}} posts', {
                count: member.posts,
                defaultValue_one: '{{count}} post'
              })}
            </span>
            {member.steps > 0 ? (
              <span>
                {t('components.native-chat.swarm.members.stepsCount', '{{count}} steps', {
                  count: member.steps,
                  defaultValue_one: '{{count}} step'
                })}
              </span>
            ) : null}
            {member.workspaceMode ? (
              <Badge variant="compactSubtle">{member.workspaceMode}</Badge>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onInsertMention && member.status !== 'killed' ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onInsertMention(`@${member.name} `)}
            >
              <AtSign aria-hidden />
              <span>{t('components.native-chat.swarm.members.mention', 'Mention')}</span>
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="xs" onClick={() => onOpenMember(member)}>
            {t('components.native-chat.swarm.members.transcript', 'Transcript')}
          </Button>
        </div>
      </div>

      {member.activity ? (
        <div className="flex items-center gap-1.5 rounded-md bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
          <Terminal aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate font-mono text-2xs">{member.activity}</span>
        </div>
      ) : null}

      {member.failure ? (
        <div className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{member.failure.text}</span>
        </div>
      ) : null}

      {member.workspace || member.branch ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-2xs text-muted-foreground">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            {member.branch ? (
              <span className="inline-flex items-center gap-1 font-mono text-foreground">
                <GitBranch aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                {member.branch}
              </span>
            ) : null}
            {member.workspace ? (
              <span className="min-w-0 truncate font-mono">{member.workspace}</span>
            ) : null}
          </div>
          {member.workspace && onOpenWorkspacePath ? (
            <Button
              type="button"
              variant="ghost"
              size="xs-compact"
              className="shrink-0"
              onClick={() => onOpenWorkspacePath(member.workspace!)}
            >
              <FolderOpen aria-hidden />
              <span>{t('components.native-chat.swarm.members.openWorkspace', 'Open')}</span>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function SwarmMembersTab({
  snapshot,
  onOpenMember,
  onInsertMention,
  onOpenWorkspacePath
}: SwarmMembersTabProps): React.JSX.Element {
  const t = useTranslate()
  const groups = useMemo(() => {
    const sorted = sortSwarmMembers(snapshot.members)
    return {
      coordinators: sorted.filter((m) => isCoordinatorMember(m)),
      roles: sorted.filter((m) => isRoleWorkerMember(m)),
      workers: sorted.filter((m) => !isCoordinatorMember(m) && !isRoleWorkerMember(m))
    }
  }, [snapshot.members])

  const sections = [
    {
      id: 'coordinator',
      label: t('components.native-chat.swarm.members.sectionCoordinator', 'Coordinator'),
      items: groups.coordinators
    },
    {
      id: 'roles',
      label: t('components.native-chat.swarm.members.sectionRoles', 'Role workers'),
      items: groups.roles
    },
    {
      id: 'workers',
      label: t('components.native-chat.swarm.members.sectionWorkers', 'Task workers'),
      items: groups.workers
    }
  ].filter((section) => section.items.length > 0)

  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
      {sections.map((section) => (
        <section key={section.id} className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
              {section.label}
            </h3>
            <span className="text-2xs text-muted-foreground tabular-nums">
              {section.items.length}
            </span>
          </div>
          <div className="space-y-2">
            {section.items.map((member) => (
              <MemberRow
                key={member.name}
                member={member}
                onOpenMember={onOpenMember}
                onInsertMention={onInsertMention}
                onOpenWorkspacePath={onOpenWorkspacePath}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
