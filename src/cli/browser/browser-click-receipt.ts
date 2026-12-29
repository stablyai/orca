import type { BrowserClickReceiptResult } from '#shared/browser/automation/browser-click-receipt'
import { BROWSER_CLICK_RECEIPT_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { isOrchestrationRetryRequestId } from '#shared/orchestration/orchestration-retry-request-id'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { getPresentStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { followUpEnvironmentArgs } from '../hosts/remote-server-selection'
import { renderCommand } from '../orchestration/recovery/orchestration-mutation-recovery'
import { resolveOrchestrationCliExecutable } from '../orchestration/recovery/orchestration-recovery-command'
import type { RuntimeClient } from '../runtime/client'
import { isRequestUnsent, rewordClientError } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { readStatusCapabilities } from '../workspaces/worktree-create-capabilities'
import { printBrowserResult } from './browser-result-output'

type Flags = ReadonlyMap<string, string | boolean>

export function getClickRequestIdFlag(flags: Map<string, string | boolean>): string | undefined {
  const requestId = getPresentStringFlag(flags, 'request-id')
  if (requestId !== undefined && !isOrchestrationRetryRequestId(requestId)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--request-id must be a UUID. Generate a new one for each click, and reuse it only to repeat or look up that click.'
    )
  }
  return requestId
}

export async function clickWithRequestId(
  client: RuntimeClient,
  flags: Flags,
  requestId: string,
  click: { element: string; worktree?: string; page?: string; expectUrl?: string }
): Promise<RuntimeRpcSuccess<RpcResultByMethod['browser.click']>> {
  const params = { ...click, requestId }
  return client
    .call('browser.click', params, {
      // Checked on the click's own connection: an older host drops the ID and would click again on a repeat.
      requestSelection: {
        paramsForStatus: (status: unknown) => {
          if (!readStatusCapabilities(status)?.includes(BROWSER_CLICK_RECEIPT_RUNTIME_CAPABILITY)) {
            throw new RuntimeClientError(
              'incompatible_runtime',
              'This Orca runtime cannot keep click receipts yet, so nothing was clicked. Update Orca on it or drop --request-id.',
              { requestSent: false }
            )
          }
          return params
        }
      }
    })
    .catch((error: unknown) => {
      throw withClickLookup(error, flags, requestId)
    })
}

/** Names the lookup when the reply was lost, because the click may still have happened. */
export function withClickLookup(error: unknown, flags: Flags, requestId: string): unknown {
  if (
    !(error instanceof RuntimeClientError) ||
    error instanceof RuntimeRpcFailureError ||
    isRequestUnsent(error)
  ) {
    return error
  }
  const lookup = renderCommand([
    resolveOrchestrationCliExecutable(),
    'browser',
    'click-receipt',
    '--request-id',
    requestId,
    ...followUpEnvironmentArgs(flags),
    '--json'
  ])
  const step = flags.has('pairing-code')
    ? `${lookup} with the same --pairing-code (it is not repeated here)`
    : lookup
  const message = error.message
    .replace(/\s*(Restart Orca and try again|Retry the command)\./g, '')
    .trim()
  return rewordClientError(
    error,
    `${message} The click may still have reached the page. Click request ID: ${requestId}.`,
    {
      ...(typeof error.data === 'object' ? error.data : {}),
      requestId,
      nextSteps: [
        `Run ${step} from this same terminal or chat before clicking again.`,
        'Repeating the same command with the same --request-id never clicks a second time.'
      ]
    }
  )
}

export const clickReceiptHandler: CommandHandler = async ({ flags, client, json }) => {
  const requestId = getClickRequestIdFlag(flags)
  if (requestId === undefined) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --request-id')
  }
  const result = await client
    .call('browser.clickReceipt', { requestId })
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca runtime cannot look up click receipts yet. Update Orca on it, or read the page to see whether the click took effect.'
        )
      }
      throw error
    })
  printBrowserResult(result, json, formatClickReceipt)
}

function formatClickReceipt(receipt: BrowserClickReceiptResult): string {
  const changed = receipt.pageChanged === null ? 'not compared' : receipt.pageChanged ? 'yes' : 'no'
  return [
    `${receipt.requestId} [${receipt.outcome}]${receipt.recordedAt ? ` ${receipt.recordedAt}` : ''}`,
    ...(receipt.urlBefore ? [`before: ${receipt.urlBefore}`] : []),
    ...(receipt.urlAfter ? [`after: ${receipt.urlAfter}`] : []),
    ...(receipt.outcome === 'delivered' ? [`page changed (hint): ${changed}`] : []),
    receipt.interpretation
  ].join('\n')
}
