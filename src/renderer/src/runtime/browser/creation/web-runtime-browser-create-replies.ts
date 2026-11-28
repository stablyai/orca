import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { BrowserTabCreateResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'

/** Layout owner: the frame position a reply names, when the host sent one. */
function frameSeqOf(result: object): { frameSeq?: number } {
  const frameSeq: unknown = Reflect.get(result, 'frameSeq')
  return typeof frameSeq === 'number' ? { frameSeq } : {}
}

export function readBrowserTabCreateResult(
  response: RuntimeRpcResponse<unknown>
): BrowserTabCreateResult {
  const result = unwrapRuntimeRpcResult(response)
  const browserPageId: unknown =
    result && typeof result === 'object' ? Reflect.get(result, 'browserPageId') : undefined
  if (typeof browserPageId !== 'string' || !result || typeof result !== 'object') {
    throw new Error('The paired runtime answered a browser tab create without a page id.')
  }
  return { browserPageId, ...frameSeqOf(result) }
}

export function readBrowserTabCloseResult(response: RuntimeRpcResponse<unknown>): {
  closed: boolean
  frameSeq?: number
} {
  const result = unwrapRuntimeRpcResult(response)
  if (!result || typeof result !== 'object') {
    return { closed: false }
  }
  return { closed: Reflect.get(result, 'closed') === true, ...frameSeqOf(result) }
}
