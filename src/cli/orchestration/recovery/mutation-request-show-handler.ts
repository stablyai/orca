import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { CommandHandler } from '../../dispatch/dispatch'
import { printOrchestrationReceipt } from '../agent-view'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'

export const ORCHESTRATION_REQUEST_SHOW_HANDLER: Record<string, CommandHandler> = {
  'orchestration request-show': async ({ flags, client, json }) => {
    const request = getRequiredStringFlag(flags, 'request')
    const on = getOptionalStringFlag(flags, 'on')
    const result = await client
      .call('orchestration.requestShow', {
        request,
        ...(on ? { on } : {})
      })
      .catch((error: unknown) => {
        if (isMethodMissing(error, HOSTS_BEFORE.v1_4_195)) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca server cannot look up orchestration mutation requests yet. Update Orca on the server, or inspect the Dispatch directly with orchestration worker-show.'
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
