import { z } from 'zod'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { BrowserTabCreateResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'

// `frameSeq`: layout owner only, the frame that shows the write; older hosts omit it.
const BrowserTabCreateReply = lazyZodSchema(() =>
  z.object({ browserPageId: z.string().min(1), frameSeq: z.number().int().optional() })
)
const BrowserTabCloseReply = lazyZodSchema(() =>
  z.object({ closed: z.boolean(), frameSeq: z.number().int().optional() })
)

export function readBrowserTabCreateResult(
  response: RuntimeRpcResponse<unknown>
): BrowserTabCreateResult {
  return BrowserTabCreateReply.parse(unwrapRuntimeRpcResult(response))
}

export function readBrowserTabCloseResult(response: RuntimeRpcResponse<unknown>): {
  closed: boolean
  frameSeq?: number
} {
  const result = BrowserTabCloseReply.parse(unwrapRuntimeRpcResult(response))
  if (!result.closed) {
    throw new Error('The paired runtime did not close the unreconciled browser tab.')
  }
  return result
}
