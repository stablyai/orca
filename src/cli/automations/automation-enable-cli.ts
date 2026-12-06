import type { Automation } from '../../shared/automations/automation-definition'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { callerChat } from './automation-caller-chat'
import {
  formatAutomationShow,
  printAutomationResult,
  type AutomationShowPayload
} from './automation-format'

function setAutomationEnabled(enabled: boolean): CommandHandler {
  return async ({ flags, client, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
    // Read the authoritative owner for fencing; older hosts omit it and impose no precondition.
    const shown = await client.call<AutomationShowPayload>('automation.show', { id })
    const expectedOwner = shown.result.owner
    const result = await client.call<{ automation: Automation }>('automation.update', {
      id,
      ...(expectedOwner ? { expectedOwner } : {}),
      updates: { enabled },
      ...callerChat()
    })
    printAutomationResult(result, json, formatAutomationShow)
  }
}

export const AUTOMATION_ENABLE_HANDLERS: Record<string, CommandHandler> = {
  'automations enable': setAutomationEnabled(true),
  'automations disable': setAutomationEnabled(false)
}
