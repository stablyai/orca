import type { RpcRequest, RpcResponse } from '../core'
import type { DeviceScope } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { WORKTREE_PS_PAGES_RUNTIME_CAPABILITY } from '../../../../shared/worktree/catalog/worktree-catalog-pages'
import { injectDeviceScope } from './runtime-rpc-device-scope-stamp'
import { isMobileE2EETextPayloadWithinLimit } from '../mobile/e2ee/mobile-e2ee-outbound-admission'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { RUNTIME_RPC_REPLY_TOO_LARGE_CODE } from '../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { WorktreeCatalogPageStore } from '../workspace-client-views/worktree-catalog-pages'
import { worktreePageReplyLease } from './runtime-rpc-worktree-page-wire'

function formatMebibytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Return a per-request oversize error before encrypted-channel 1013 would close the socket and every
 *  sibling RPC. The sender returns false when an error went out in the reply's place. */
export function limitRuntimeRpcReplySize(
  requestId: string,
  reply: (response: string) => void,
  buildError: (id: string, code: string, message: string) => RpcResponse,
  /** Keeps an oversize reply for a client that reads it in parts; returns the reply naming it. */
  stageReply?: (response: string, bytes: number) => RpcResponse | null
): (response: string) => boolean {
  return (response) => {
    if (isMobileE2EETextPayloadWithinLimit(response)) {
      reply(response)
      return true
    }
    const bytes = Buffer.byteLength(response, 'utf8')
    const staged = stageReply?.(response, bytes)
    if (staged) {
      reply(JSON.stringify(staged))
      return false
    }
    reply(
      JSON.stringify(
        buildError(
          requestId,
          RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
          `The result (${formatMebibytes(bytes)}) is larger than the ${formatMebibytes(REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES)} a remote connection can carry in one reply.`
        )
      )
    )
    return false
  }
}

export function runtimeRpcDeviceReply(args: {
  request: RpcRequest
  reply: (response: string) => void
  scope: DeviceScope
  connectionCapabilities?: readonly string[]
  worktreeCatalogPages?: WorktreeCatalogPageStore
  buildError: (id: string, code: string, message: string) => RpcResponse
  stager: () => Parameters<typeof limitRuntimeRpcReplySize>[3]
}) {
  const { request, reply, buildError, scope, connectionCapabilities, worktreeCatalogPages } = args
  const lease = worktreePageReplyLease(request)
  if (lease) {
    // Paged wire replies have their own exact byte guard and are never staged.
    return {
      send(response: string) {
        reply(response)
        return true
      },
      context: { worktreeCatalogPages, holdWorktreePageReply: lease.hold },
      dispose: lease.dispose
    }
  }
  const bounded = limitRuntimeRpcReplySize(request.id, reply, buildError, args.stager())
  if (request.method !== 'status.get') {
    return { send: bounded }
  }
  const capabilities = worktreeCatalogPages
    ? [...(connectionCapabilities ?? []), WORKTREE_PS_PAGES_RUNTIME_CAPABILITY]
    : connectionCapabilities
  return { send: (response: string) => bounded(injectDeviceScope(response, scope, capabilities)) }
}
