import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import { taskMutationEnvelopeSchema } from '../../task-provider-entity-reply-schema'

type GiteaTask = Extract<TaskItem, { provider: 'gitea' }>

// Gitea writes answer { ok } or { ok: false, error }; callers word their own fallback.
const giteaMutationReader = rpcResultVariant('gitea-mutation', taskMutationEnvelopeSchema)

const giteaCommentWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitea.add-issue-comment',
    method: 'gitea.addIssueComment',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: giteaMutationReader
  })
)

const giteaIssueUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitea.update-issue',
    method: 'gitea.updateIssue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: giteaMutationReader
  })
)

const giteaPullRequestUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitea.update-pr',
    method: 'gitea.prUpdate',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: giteaMutationReader
  })
)

const WRITE_TIMEOUT = { timeoutMs: 30_000 }

function ensureWritten(result: { ok?: boolean; error?: string }, fallback: string): void {
  if (result.ok !== true) {
    throw new Error(result.error ?? fallback)
  }
}

/** Issue and PR comments share Gitea's issue-comment endpoint. */
export async function writeGiteaComment(
  client: RpcClient,
  item: GiteaTask,
  body: string
): Promise<void> {
  const reply = await giteaCommentWrite.request(
    client,
    { repo: `id:${item.source.repoId}`, number: item.source.number, body },
    WRITE_TIMEOUT
  )
  ensureWritten(giteaCommentWrite.interpret(reply), 'Failed to add comment')
}

export async function writeGiteaState(
  client: RpcClient,
  item: GiteaTask,
  state: 'open' | 'closed'
): Promise<void> {
  const params = {
    repo: `id:${item.source.repoId}`,
    number: item.source.number,
    updates: { state }
  }
  const result =
    item.source.type === 'pr'
      ? giteaPullRequestUpdate.interpret(
          await giteaPullRequestUpdate.request(client, params, WRITE_TIMEOUT)
        )
      : giteaIssueUpdate.interpret(await giteaIssueUpdate.request(client, params, WRITE_TIMEOUT))
  ensureWritten(result, 'Failed to update Gitea item')
}
