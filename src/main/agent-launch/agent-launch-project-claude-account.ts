import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { resolveProjectClaudeAccount } from '../claude-accounts/project-claude-account-resolution'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { WorkspaceLookupsPart } from '../runtime/workspaces/catalog/workspace-lookups-part'
import type { AgentLaunchSupportPlace, CreateSupportRuntime } from './agent-launch-support-place'

export type ProjectClaudeAccountRuntime = Pick<OrcaRuntimeService, 'showRepo'> & {
  parts: { catalog: Pick<WorkspaceLookupsPart, 'listRepos'> }
}

export type AgentLaunchModeHostRuntime = CreateSupportRuntime & ProjectClaudeAccountRuntime

export const PROJECT_CLAUDE_ACCOUNT_DETAIL =
  'this project runs Claude on its saved account, which only a terminal can do'

/**
 * The saved account a Claude launch in this workspace, or in the repo a workspace is about to be
 * created in, pins its terminal spawn to; a structured session has no way to run on it, so a
 * host-side launch downgrades the way the renderer's plan does. An unresolvable repo is unpinned.
 */
export async function projectClaudeAccountForLaunch(
  runtime: ProjectClaudeAccountRuntime,
  place: AgentLaunchSupportPlace,
  agent: TuiAgent | undefined
): Promise<string | undefined> {
  if (agent !== 'claude') {
    return undefined
  }
  if ('repoSelector' in place) {
    const repo = await runtime.showRepo(place.repoSelector).catch(() => undefined)
    return repo ? resolveProjectClaudeAccount({ getRepo: () => repo, repoId: repo.id }) : undefined
  }
  const repos = runtime.parts.catalog.listRepos()
  return resolveProjectClaudeAccount({
    getRepo: (repoId) => repos.find((repo) => repo.id === repoId),
    worktreeId: place.worktreeId
  })
}
