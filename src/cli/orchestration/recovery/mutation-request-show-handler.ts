import type { CommandHandler } from '../../dispatch/dispatch'
import { printOrchestrationReceipt } from '../agent-view'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { OrchestrationMutationRequestShowResult } from '../../../shared/orchestration/orchestration-mutation-request'

export const ORCHESTRATION_REQUEST_SHOW_HANDLER: Record<string, CommandHandler> = {
  'orchestration request-show': async ({ flags, client, json }) => {
    const request = getRequiredStringFlag(flags, 'request')
    const on = getOptionalStringFlag(flags, 'on')
    const result = await client
      .call<OrchestrationMutationRequestShowResult>('orchestration.requestShow', {
        request,
        ...(on ? { on } : {})
      })
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Quibo server cannot look up orchestration mutation requests yet. Update Quibo on the server, or inspect the Dispatch directly with orchestration worker-show.'
          )
        }
        throw error
      })
    printOrchestrationReceipt(
      result,
      { flags, json },
      (value) =>
        `${value.requestId} [${value.state}]${value.method ? ` ${value.method}` : ''}\n${value.interpretation}`
    )
  }
}
