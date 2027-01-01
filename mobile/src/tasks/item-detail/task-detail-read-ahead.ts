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

let ahead: {
  client: RpcClient
  item: GitHubTask
  askedAt: number
  reply: Promise<RpcResponse>
} | null = null

function askGitHub(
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
  const reply = readAhead(client, async () => askGitHub(client, item, false))
  // The opened page says what failed.
  reply?.catch(() => {})
  ahead = reply && { client, item, askedAt: Date.now(), reply }
}

/** A GitHub item's details for its page: what the press that opened it asked for, else a read now. */
export async function readGitHubTask(
  client: RpcClient,
  item: GitHubTask,
  /** The person's own Refresh. */
  canonical: boolean,
  isOpening: boolean
): Promise<{ reply: RpcResponse; askedAt: number }> {
  const now = Date.now()
  const pressed = ahead
  ahead = null
  if (
    isOpening &&
    pressed?.client === client &&
    sameGitHubTask(pressed.item, item) &&
    now - pressed.askedAt < PRESS_LASTS_MS
  ) {
    const reply = await pressed.reply.catch(() => null)
    // A refused press is asked again, so only that second refusal is shown.
    if (reply?.ok) {
      return { reply, askedAt: pressed.askedAt }
    }
  }
  return { reply: await askGitHub(client, item, canonical), askedAt: now }
}
