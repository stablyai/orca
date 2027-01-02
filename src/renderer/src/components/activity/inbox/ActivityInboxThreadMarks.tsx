import React from 'react'
import { Folder, SquareTerminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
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

export function ThreadAgentMark({ thread }: { thread: AgentPaneThread }): React.JSX.Element {
  const executionHostId = getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId)
  const label = recomputeOn([revision, statuses], () =>
    getAgentLabel(thread.agentType, executionHostId, statuses)
  )
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex">
      <AgentTypeIcon agentType={thread.agentType} executionHostId={executionHostId} size={12} />
    </span>
  )
}
