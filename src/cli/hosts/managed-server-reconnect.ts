// Updates can close this connection mid-call; report the outcome from status after the runtime returns.
import type { OrcadManagedRuntimeStatus } from '../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { HandlerContext } from '../dispatch/dispatch'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { environmentFlag } from './remote-server-selection'

const STATUS_ATTEMPTS = 15
const STATUS_RETRY_MS = 2_000

export async function reportAfterClosedConnection(
  { client, json }: HandlerContext,
  selector: { selector: string },
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<void> {
  const environment = environmentFlag(selector.selector)
  for (let attempt = 0; attempt < STATUS_ATTEMPTS; attempt++) {
    await sleep(STATUS_RETRY_MS)
    let response: RuntimeRpcSuccess<OrcadManagedRuntimeStatus>
    try {
      response = await client.call<OrcadManagedRuntimeStatus>('managedServer.status', selector)
    } catch {
      continue
    }
    const status = response.result
    if (status.recovery) {
      throw new RuntimeClientError(
        'managed_server_interrupted',
        `The ${status.recovery.operation} of ${status.recovery.version} was interrupted. Run \`${resolveInvokedCliCommand()} environment recover ${environment}\`.`,
        status
      )
    }
    if (status.deferredUpdate) {
      throw new RuntimeClientError('managed_server_deferred', status.deferredUpdate.reason, status)
    }
    printResult(
      response,
      json,
      (value) =>
        `The server restarted during the action and now runs ${value.activeVersion ?? 'no version'}.`
    )
    return
  }
  throw new RuntimeClientError(
    'managed_server_in_progress',
    `The connection closed while the server restarted, and it has not answered since. Check \`${resolveInvokedCliCommand()} environment status ${environment}\`.`
  )
}
