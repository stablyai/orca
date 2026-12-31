import { readAhead } from '../../query/read-ahead'
import { withGitHubTargetOperation } from '../../source-control/review/github-operations/github-work-item-operation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { requireGitHubTaskTarget, sameGitHubTask } from './github-task-identity'
import { githubItemDetailRead } from './mobile-task-item-detail-operations'

type GitHubTask = Extract<TaskItem, { provider: 'github' }>

// A tap ends within a second of its press; anything older was not opened.
const PRESS_LASTS_MS = 5_000

type TaskDetailRead = { reply: Promise<RpcResponse>; startedAt: number }

let ahead: (TaskDetailRead & { client: RpcClient; item: GitHubTask }) | null = null

/** A GitHub item's details, exactly as listed; `canonical` for the person's own Refresh. */
export function readGitHubTaskDetail(
  client: RpcClient,
  { source }: GitHubTask,
  canonical: boolean
): Promise<RpcResponse> {
  const target = requireGitHubTaskTarget(source)
  const params = { repo: `id:${source.repoId}`, number: target.number, type: target.type }
  return withGitHubTargetOperation({
    client,
    params,
    ownerRepo: target.repository,
    read: true,
    canonical,
    send: (selected, exact, options) =>
      githubItemDetailRead.request(selected, { ...params, ...exact }, options)
  })
}

/** Reads an item's details as its row is pressed. Only GitHub's: GitLab's read also settles comments. */
export function readTaskDetailAhead(client: RpcClient, item: TaskItem): void {
  if (item.provider !== 'github') {
    return
  }
  const reply = readAhead(client, async () => readGitHubTaskDetail(client, item, false))
  // The opened page says what failed.
  reply?.catch(() => {})
  ahead = reply && { client, item, startedAt: Date.now(), reply }
}

/** The read the press that opened this item sent, once. */
export function takeTaskDetailAhead(client: RpcClient, item: GitHubTask): TaskDetailRead | null {
  const taken = ahead
  ahead = null
  return taken?.client === client &&
    sameGitHubTask(taken.item, item) &&
    Date.now() - taken.startedAt < PRESS_LASTS_MS
    ? taken
    : null
}
