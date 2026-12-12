import type { StructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { capacityRoutingEnabled, type CapacityRoutingSettings } from './capacity-account-routing'

export async function capacityNewChatAgent(input: {
  agent: StructuredAgentId
  allowed: boolean
  settings: () => CapacityRoutingSettings
  existing: () => Promise<Pick<AgentSessionRecord, 'provider'> | null | undefined>
  check: (provider: string) => Promise<unknown>
  geminiSupported: () => Promise<boolean>
}): Promise<StructuredAgentId> {
  const settings = input.settings()
  if (!input.allowed || (input.agent !== 'claude' && input.agent !== 'codex')) {
    return input.agent
  }
  const existing = await input.existing()
  if (existing) {
    return existing.provider
  }
  if (
    !capacityRoutingEnabled(settings, input.agent) ||
    !capacityRoutingEnabled(settings, 'gemini')
  ) {
    return input.agent
  }
  try {
    await input.check(input.agent)
    return input.agent
  } catch (error) {
    if (
      !(error instanceof AgentSessionPreSpawnError) ||
      error.reason !== 'accountCapacityUnavailable'
    ) {
      throw error
    }
    if (!(await input.geminiSupported())) {
      throw error
    }
  }
  await input.check('gemini')
  if (
    !capacityRoutingEnabled(input.settings(), 'gemini') ||
    input.settings().accountBudgets !== settings.accountBudgets
  ) {
    throw new Error('Gemini routing changed during selection. Retry the launch.')
  }
  return 'gemini'
}
