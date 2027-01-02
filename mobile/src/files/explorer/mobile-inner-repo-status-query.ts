import type { UseQueryResult } from '@tanstack/react-query'
import {
  createInnerRepoStatus,
  isInnerRepoAnswer,
  type InnerRepoStatus,
  type InnerRepoStatuses
} from '#shared/git/status/inner-repo-status'
import { defineHostQuery } from '../../query/host-query'
import type { HostQueryTarget } from '../../query/host-query-key'
import { isMobileGitUnavailableReply } from '../../source-control/changes/mobile-git-status'
import {
  gitStatusHostPayloadSchema,
  type MobileGitStatusHostPayload
} from '../../source-control/git/git-status-reply-schema'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

const innerRepoStatusRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.inner-repo-status',
    method: 'git.submoduleStatus',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('inner-repo-status', gitStatusHostPayloadSchema)
  })
)

/** Null: this computer does not let phones ask. */
type InnerRepoRead = Pick<MobileGitStatusHostPayload, 'entries' | 'ignoreCase'> & { path: string }

async function readInnerRepoStatus(
  client: RpcClient,
  target: HostQueryTarget,
  { path }: { path: string }
): Promise<InnerRepoRead | null> {
  const reply = await innerRepoStatusRead.request(client, {
    worktree: `id:${target.worktree ?? ''}`,
    submodulePath: path,
    uncommittedOnly: true
  })
  if (isMobileGitUnavailableReply(reply)) {
    return null
  }
  const status = innerRepoStatusRead.interpret(reply)
  // A rejected read keeps the last letters instead of showing the files as unchanged.
  if (!isInnerRepoAnswer(status)) {
    throw new Error(status.readError ?? 'The inner repository did not answer')
  }
  return { path, entries: status.entries, ignoreCase: status.ignoreCase }
}

/** A submodule's or inner repo's own changes, kept as fresh as the workspace's own status. */
export const innerRepoStatusQuery = defineHostQuery({
  family: 'git.submoduleStatus',
  staleTime: ({ state }) => (state.data === null ? Infinity : 3_000),
  refetchOnWindowFocus: true,
  fetch: readInnerRepoStatus
})

// A relayed server's statuses get no desktop signal, so its reads hold no event stream.
export const serverInnerRepoStatusQuery = defineHostQuery({
  family: 'git.submoduleStatus.server',
  staleTime: innerRepoStatusQuery.staleTime,
  refetchOnWindowFocus: true,
  fetch: readInnerRepoStatus
})

const statusByRead = new WeakMap<InnerRepoRead, InnerRepoStatus>()

/** A plain list, so equal answers keep its identity. */
export const pickInnerRepoReads = (
  results: UseQueryResult<InnerRepoRead | null>[]
): InnerRepoRead[] => results.flatMap(({ data }) => (data ? [data] : []))

export function innerRepoStatusesOf(reads: readonly InnerRepoRead[]): InnerRepoStatuses {
  return new Map(
    reads.map((read) => {
      const status = statusByRead.get(read) ?? createInnerRepoStatus(read)
      statusByRead.set(read, status)
      return [read.path, status]
    })
  )
}
