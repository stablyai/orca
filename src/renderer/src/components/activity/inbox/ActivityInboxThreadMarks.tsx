import React from 'react'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { Folder, SquareTerminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { AgentPaneThread } from '../threads/activity-thread-types'

/** Folder workspaces and standalone terminals have no project, so they show what they are instead. */
export function ThreadProjectMark({ thread }: { thread: AgentPaneThread }): React.JSX.Element {
  if (thread.repo) {
    const name = thread.repo.displayName
    return (
      <span role="img" aria-label={name} title={name} className="inline-flex">
        <RepoMark repo={thread.repo} />
      </span>
    )
  }
  // The floating terminal has a path once its folder is known, so an empty path isn't enough.
  const isTerminal = !thread.worktree.path || isFloatingWorkspaceId(thread.worktree.id)
  const Icon = isTerminal ? SquareTerminal : Folder
  return <Icon className="size-3.5 text-muted-foreground" aria-hidden />
}

export function AgentTypeMark({
  agentType,
  size = 12
}: {
  agentType: AgentType
  size?: number
}): React.JSX.Element {
  const label = formatAgentTypeLabel(agentType)
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex">
      <AgentTypeIcon agentType={agentType} size={size} />
    </span>
  )
}

export function ThreadAgentMark({ thread }: { thread: AgentPaneThread }): React.JSX.Element {
  return <AgentTypeMark agentType={thread.agentType} />
}
