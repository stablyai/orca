import type { RpcRequest, RpcResponse } from '../core'
import {
  hasWorktreePsPage,
  WORKTREE_PS_PAGE_MAX_BYTES,
  WORKTREE_PS_PAGE_MAX_ERROR_BYTES
} from '../../../../shared/worktree/catalog/worktree-catalog-pages'
import { fitsWorktreePageRequestId } from '../workspace-client-views/worktree-catalog-page-wire'
import { wrappedCallInPartsRequest } from './runtime-rpc-staged-replies'

type Reply = (response: string) => void

export function worktreePageReplyLease(request: RpcRequest) {
  if (request.method !== 'worktree.ps' || !hasWorktreePsPage(request.params)) {
    return undefined
  }
  let release: (() => void) | undefined
  return {
    hold(next: () => void) {
      release = next
    },
    dispose() {
      release?.()
    }
  }
}

function isWorktreePageWireRequest(request: RpcRequest): boolean {
  const unwrapped = wrappedCallInPartsRequest(request)
  const actual = unwrapped && unwrapped !== 'invalid' ? unwrapped : request
  return actual.method === 'worktree.ps' && hasWorktreePsPage(actual.params)
}

export function fencedRpcRequestId(raw: string): { id: string; pageIdTooLong: boolean } {
  try {
    const request: unknown = JSON.parse(raw)
    if (
      typeof request === 'object' &&
      request !== null &&
      'id' in request &&
      typeof request.id === 'string' &&
      request.id.length > 0
    ) {
      const { id } = request
      const pageIdTooLong =
        !fitsWorktreePageRequestId(id) &&
        'method' in request &&
        typeof request.method === 'string' &&
        isWorktreePageWireRequest({
          id,
          authToken: '',
          method: request.method,
          params: 'params' in request ? request.params : undefined
        })
      return { id: pageIdTooLong ? 'id-too-long' : id, pageIdTooLong }
    }
  } catch {}
  return { id: 'unknown', pageIdTooLong: false }
}

export function admitWorktreePageWire(
  request: RpcRequest,
  reply: Reply,
  buildError: (id: string, code: string, message: string) => RpcResponse
): Reply | null {
  const unwrapped = wrappedCallInPartsRequest(request)
  const actualRequest = unwrapped && unwrapped !== 'invalid' ? unwrapped : request
  if (actualRequest.method !== 'worktree.ps' || !hasWorktreePsPage(actualRequest.params)) {
    return reply
  }
  if (!fitsWorktreePageRequestId(request.id)) {
    reply(JSON.stringify(buildError('id-too-long', 'request_id_too_long', 'Request id too long.')))
    return null
  }
  const id = request.id
  if (
    unwrapped ||
    actualRequest.binaryChannel !== undefined ||
    (actualRequest.executionHost !== undefined && actualRequest.executionHost !== 'local')
  ) {
    reply(
      JSON.stringify(
        buildError(id, 'page_owner_required', 'Paged reads need a paired phone connection.')
      )
    )
    return null
  }
  const errorPrefix = `{"id":${JSON.stringify(id)},"ok":false,`
  return (response) => {
    const limit = response.startsWith(errorPrefix)
      ? WORKTREE_PS_PAGE_MAX_ERROR_BYTES
      : WORKTREE_PS_PAGE_MAX_BYTES
    reply(
      Buffer.byteLength(response) <= limit
        ? response
        : JSON.stringify(buildError(id, 'page_bound_internal', 'A page exceeded its byte budget.'))
    )
  }
}
