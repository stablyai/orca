import { useAppStoreKey } from '@/store/use-app-store-keys'
import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { ArrowRight, Layers } from 'lucide-react'
import { IconTaskStartSplit } from '@/components/bots/send-to-bot/IconTaskStartSplit'
import { SendToBotMenuItem } from '@/components/bots/send-to-bot/TaskStartSplit'
import { jiraSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

export function JiraLinkedWorkspaceAction({
  issue,
  workspaces,
  onOpenWorkspace,
  onStartWorkspace,
  hasReachableBot
}: {
  issue: JiraIssue
  workspaces: readonly Worktree[]
  onOpenWorkspace: (workspace: Worktree) => void
  onStartWorkspace: (issue: JiraIssue) => void
  hasReachableBot: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('jira.workspace.linkedCount', '{{count}} workspaces linked to {{key}}', {
    count: workspaces.length,
    key: issue.key,
    defaultValue_one: '{{count}} workspace linked to {{key}}'
  })
  const trigger = (
    <Button
      variant={hasReachableBot ? 'ghost-on-accent' : 'ghost'}
      size="xs"
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation()
      }}
    >
      <Layers className="size-3.5" />
      <span>{workspaces.length}</span>
    </Button>
  )
  const items = (
    <>
      <LinkedWorkspaceItems workspaces={workspaces} onOpenWorkspace={onOpenWorkspace} />
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => onStartWorkspace(issue)}>
        <ArrowRight className="size-3.5" />
        {t('jira.workspace.startAnother', 'Start new workspace')}
      </DropdownMenuItem>
    </>
  )
  return (
    <IconTaskStartSplit
      menu={
        hasReachableBot ? (
          <>
            <SendToBotMenuItem target={jiraSendTarget(issue, 'list')} />
            <DropdownMenuSeparator />
            {items}
          </>
        ) : null
      }
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
    </IconTaskStartSplit>
  )
}

// Read live activity only while the dropdown contents are mounted.
function LinkedWorkspaceItems({
  workspaces,
  onOpenWorkspace
}: {
  workspaces: readonly Worktree[]
  onOpenWorkspace: (workspace: Worktree) => void
}): React.JSX.Element {
  const worktreeActivityStamps = useAppStoreKey('worktreeActivityStamps')
  const folderActivityStamps = useAppStoreKey('folderActivityStamps')
  const ordered = withWorkspaceActivityStamps(workspaces, {
    worktreeActivityStamps,
    folderActivityStamps
  }).toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)
  return (
    <>
      {ordered.map((workspace) => (
        <DropdownMenuItem
          key={composeWorktreeHostIdentity(workspace.hostId, workspace.id)}
          onSelect={() => onOpenWorkspace(workspace)}
        >
          <Layers className="size-3.5" />
          <span className="min-w-0 truncate">
            {workspace.displayName || workspace.branch || workspace.path}
          </span>
        </DropdownMenuItem>
      ))}
    </>
  )
}
