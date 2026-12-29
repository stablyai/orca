import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeFileOpenResult } from '../../shared/file-access/runtime-editor-file-open'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

const NO_APP_WINDOW_MESSAGE =
  'This Orca server has no app window, so it cannot open files as tabs. Nothing was opened.'

function isRendererUnavailable(error: unknown): boolean {
  return (
    error instanceof RuntimeClientError &&
    (error.code === 'renderer_unavailable' ||
      (error.code === 'runtime_error' && error.message === 'renderer_unavailable'))
  )
}

/** Keep renderer_unavailable on the wire for mobile fallback; add CLI-specific recovery here. */
export async function callFileOpen(
  ctx: HandlerContext,
  method: 'files.open' | 'files.openDiff',
  params: Record<string, unknown>
): Promise<RuntimeRpcSuccess<RuntimeFileOpenResult>> {
  try {
    return await ctx.client.call<RpcResultByMethod[typeof method]>(method, {
      ...params,
      allowTaskFolderMembers: true
    })
  } catch (error) {
    if (!isRendererUnavailable(error)) {
      throw error
    }
    throw new RuntimeClientError('renderer_unavailable', NO_APP_WINDOW_MESSAGE, {
      nextSteps: [
        'Open the file from the file explorer of an Orca app or mobile app connected to this server.',
        'To point a user at the file, give its path in your reply instead of opening a tab.'
      ]
    })
  }
}
