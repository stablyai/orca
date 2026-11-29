import type { GiteaWorkItemFilter } from '../../../../../src/shared/gitea/gitea-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import type { GiteaTaskWorkItem, RepoSummary } from '../../mobile-tasks-provider-detail-types'
import type { GiteaView } from '../../mobile-tasks-view-state-types'
import { giteaWorkItemListSchema, type GiteaWorkItemRow } from './gitea-reply-schema'

// Matches the desktop Tasks page's per-repo page size.
const GITEA_TASK_LIMIT = 50

export const giteaWorkItemListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitea.work-item-list',
    method: 'gitea.listWorkItems',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitea-work-items', giteaWorkItemListSchema)
  })
)

export function giteaStatusLabel(item: Pick<GiteaTaskWorkItem, 'type' | 'state' | 'draft'>) {
  if (item.type === 'pr' && item.state === 'merged') {
    return 'Merged'
  }
  if (item.type === 'pr' && item.draft && item.state === 'open') {
    return 'Draft'
  }
  return item.state === 'closed' ? 'Closed' : 'Open'
}

export function createGiteaTask(
  repo: RepoSummary,
  row: GiteaWorkItemRow
): Extract<TaskItem, { provider: 'gitea' }> {
  const type = row.type === 'pull' ? 'pr' : 'issue'
  const source: GiteaTaskWorkItem = {
    id: row.id,
    type,
    number: row.number,
    title: row.title,
    state: row.state,
    draft: row.draft === true,
    url: row.url,
    updatedAt: row.updatedAt,
    author: row.author?.login ?? null,
    repoId: repo.id,
    repoName: repo.displayName
  }
  return {
    key: `gitea:${repo.id}:${type}:${row.number}`,
    provider: 'gitea',
    title: row.title,
    subtitle: `${repo.displayName} #${row.number}`,
    status: giteaStatusLabel(source),
    updatedAt: row.updatedAt,
    source
  }
}

/** One repo's rows; Issues and PRs read their own kind so neither crowds the other out, as on desktop. */
export async function readGiteaRepoTasks(
  client: RpcClient,
  repo: RepoSummary,
  args: { view: GiteaView; filter: GiteaWorkItemFilter }
): Promise<TaskItem[]> {
  const reply = await giteaWorkItemListRead.request(client, {
    repo: `id:${repo.id}`,
    // The desktop's "All open" is the host's default filter.
    ...(args.filter === 'all' ? {} : { filter: args.filter }),
    ...(args.view === 'issues' ? { kind: 'issues' as const } : {}),
    ...(args.view === 'prs' ? { kind: 'pulls' as const } : {}),
    limit: GITEA_TASK_LIMIT
  })
  return giteaWorkItemListRead.interpret(reply).map((row) => createGiteaTask(repo, row))
}
