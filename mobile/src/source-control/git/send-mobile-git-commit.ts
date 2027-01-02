import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '#shared/git/commands/git-write-rpc-timeout'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  isWriteUnconfirmed,
  recoverRememberedWrite,
  sendRememberedWrite,
  type RememberedReply
} from '../../transport/rpc/remembered-write'
import { UnconfirmedCommitError } from '../commits/unconfirmed-commit'
import { gitCommitRun } from './mobile-git-mutation-operations'

const COMMIT_WRITE = {
  method: gitCommitRun.operation.method,
  options: { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
}

/** Commits once; when the reply is lost, the answer still comes from the host that ran the hooks. */
export async function sendMobileGitCommit(
  client: RpcClient,
  worktreeId: string,
  message: string,
  {
    reconnectWaitMs,
    beforeSend
  }: {
    reconnectWaitMs?: number
    /** Gets the id that `recoverMobileGitCommit` asks with. */
    beforeSend?: (clientWriteId: string) => Promise<void>
  } = {}
): Promise<RememberedReply> {
  try {
    return await sendRememberedWrite(
      client,
      { ...COMMIT_WRITE, reconnectWaitMs },
      async (host, clientWriteId) => {
        await beforeSend?.(clientWriteId)
        return await gitCommitRun.request(
          host,
          { worktree: `id:${worktreeId}`, message, clientWriteId },
          COMMIT_WRITE.options
        )
      }
    )
  } catch (error) {
    throw isWriteUnconfirmed(error) ? new UnconfirmedCommitError() : error
  }
}

/** Whether a commit sent before the app was closed was made; it never commits again. */
export async function recoverMobileGitCommit(
  client: RpcClient,
  clientWriteId: string
): Promise<boolean> {
  try {
    const answer = await recoverRememberedWrite(client, COMMIT_WRITE, clientWriteId)
    return answer !== null && gitCommitRun.interpret(answer.reply).success === true
  } catch {
    return false
  }
}
