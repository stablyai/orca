import type { CommandHandler } from '../dispatch/dispatch'
import type { AutomationShowPayload } from './automation-format'

export async function resolveAutomationMutationState(
  client: Parameters<CommandHandler>[0]['client'],
  id: string
): Promise<AutomationShowPayload> {
  const result = await client.call<AutomationShowPayload>('automation.show', { id })
  return result.result
}
