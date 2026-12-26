import type { Repo } from '../../shared/repository/repo-types'
import {
  resolveGitHubReferences,
  type GitHubReferencePreview
} from '../../shared/workspace-attachments/github-reference'
import type { WorkspaceAttachment } from '../../shared/worktree/types'
import type { RuntimeClient } from '../runtime/client'
import type { CliRepoTarget } from '../workspaces/worktree-project-target'

export async function resolveAddedGitHubReferences(
  client: RuntimeClient,
  target: CliRepoTarget,
  items: WorkspaceAttachment[]
): Promise<WorkspaceAttachment[]> {
  if (!items.some((item) => item.provider === 'github')) {
    return items
  }
  const repo = await client
    .call<{ repo: Repo }>('repo.show', target, { timeoutMs: 2_000 })
    .then(({ result }) => result.repo)
    .catch(() => null)
  if (!repo) {
    return items
  }
  return resolveGitHubReferences(repo, items, async ({ repository, number, type }, timeoutMs) => {
    const { result } = await client.call<GitHubReferencePreview>(
      'github.workItemByOwnerRepo',
      {
        repo: `id:${repo.id}`,
        repoHostId: target.repoHostId,
        owner: repository.owner,
        ownerRepo: repository.repo,
        host: repository.host ?? 'github.com',
        number,
        type,
        preview: true,
        speculative: true,
        previewTimeoutMs: timeoutMs
      },
      { timeoutMs }
    )
    return result
  })
}
