import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '../../../../src/shared/git/commands/git-write-rpc-timeout'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isWriteUnconfirmed, sendRememberedWrite } from '../../transport/rpc/remembered-write'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { UnconfirmedCommitError } from '../commits/unconfirmed-commit'
import { gitCommitRun } from './mobile-git-mutation-operations'

/** Commits once; when the reply is lost, the answer still comes from the host that ran the hooks. */
export async function sendMobileGitCommit(
  client: RpcClient,
  worktreeId: string,
  message: string,
  reconnectWaitMs?: number
): Promise<RpcResponse> {
  const options = { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
  try {
    return await sendRememberedWrite(
      client,
      { method: gitCommitRun.operation.method, options, reconnectWaitMs },
      (host, clientWriteId) =>
        gitCommitRun.request(
          host,
          { worktree: `id:${worktreeId}`, message, clientWriteId },
          options
        )
    )
  } catch (error) {
    throw isWriteUnconfirmed(error) ? new UnconfirmedCommitError() : error
  }
}
