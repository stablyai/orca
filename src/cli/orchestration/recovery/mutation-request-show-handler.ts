import type { CommandHandler } from '../../dispatch/dispatch'
import { printOrchestrationReceipt } from '../agent-view'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'

export const ORCHESTRATION_REQUEST_SHOW_HANDLER: Record<string, CommandHandler> = {
  'orchestration request-show': async ({ flags, client, json }) => {
    const request = getRequiredStringFlag(flags, 'request')
    const on = getOptionalStringFlag(flags, 'on')
    const result = await client.call('orchestration.requestShow', {
      request,
      ...(on ? { on } : {})
    })
    printOrchestrationReceipt(
      result,
      { flags, json },
      (value) =>
        `${value.requestId} [${value.state}]${value.method ? ` ${value.method}` : ''}\n${value.interpretation}`
    )
  }
}
