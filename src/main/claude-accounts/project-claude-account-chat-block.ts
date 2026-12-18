import type { Repo } from '../../shared/repository/repo-types'
import {
  claudeAccountPinningUnsupportedReason,
  isPinnableClaudeAccountId
} from '../../shared/claude/project-claude-account-preference'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { getRepoRoutingConnectionId } from '../../shared/execution-host/execution-host'
import { resolveProjectClaudeAccount } from './project-claude-account-resolution'

export function isClaudeChatBlockedByProjectPin(input: {
  repos: readonly Repo[]
  workspaceId: string
  wslDistro: string | null
  executionHostId?: string
}): boolean {
  const repoId = getRepoIdFromWorktreeId(input.workspaceId)
  const repo = input.repos.find((candidate) => candidate.id === repoId)
  if (
    !repo ||
    claudeAccountPinningUnsupportedReason({
      connectionId: getRepoRoutingConnectionId(repo),
      wsl: input.wslDistro !== null
    })
  ) {
    return false
  }
  return isPinnableClaudeAccountId(
    resolveProjectClaudeAccount({ getRepo: () => repo, repoId: repo.id })
  )
}
