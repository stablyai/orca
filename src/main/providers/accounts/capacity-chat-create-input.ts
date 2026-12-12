import type { OrcaRuntimeWithGetStructuredAgentSessionCreateSupport } from '../../runtime/session-tabs/chat/structured-session-create-support'
import type { RuntimeAccountController } from '../../runtime/agent-session/environment/runtime-account-controller'
import type { StructuredAgentSessionCreateIntentInput } from '../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { capacityNewChatAgent } from './capacity-new-chat-routing'
import { assertGeminiCapacityLaunchEnvironment } from './capacity-gemini-routing'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { agentSessionRefusalError } from '../../../shared/agent-session/failures/agent-session-wire-refusals'

export function allowsCapacityFallback(input: {
  resumeFrom?: unknown
  forkFrom?: unknown
  options?: Readonly<Record<string, string>>
}): boolean {
  return (
    !input.resumeFrom &&
    !input.forkFrom &&
    Object.keys(input.options ?? {}).every((key) => key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
  )
}

export async function capacityChatCreateInput(
  runtime: Pick<
    OrcaRuntimeWithGetStructuredAgentSessionCreateSupport,
    'requireStore' | 'ensureStructuredAgentSessionHost' | 'getStructuredAgentSessionCreateSupport'
  >,
  accounts: RuntimeAccountController,
  input: StructuredAgentSessionCreateIntentInput
): Promise<StructuredAgentSessionCreateIntentInput> {
  const agent = await capacityNewChatAgent({
    agent: input.agent,
    allowed: input.allowCapacityFallback === true && !input.resumeFrom && !input.forkFrom,
    settings: () => runtime.requireStore().getSettings(),
    existing: async () => {
      await runtime.ensureStructuredAgentSessionHost()
      const host = getStructuredAgentSessionHost()
      if (!host) {
        throw new Error('Chat host is unavailable for capacity routing.')
      }
      return host.deps.store.getRecord(input.envelope.sessionId)
    },
    check: async (provider) => {
      await assertGeminiCapacityLaunchEnvironment(provider, runtime.requireStore().getSettings())
      return accounts.resolveCapacityAccount({
        provider,
        settings: () => runtime.requireStore().getSettings()
      })
    },
    geminiSupported: async () =>
      (
        await runtime.getStructuredAgentSessionCreateSupport(input.worktree, 'gemini', {
          requireInstalledChatProgram: true
        })
      ).supported
  }).catch((error: unknown) => {
    if (
      error instanceof AgentSessionPreSpawnError &&
      error.reason === 'accountCapacityUnavailable'
    ) {
      throw agentSessionRefusalError('agent_session_operation_invalid', {
        reason: 'accountCapacityUnavailable'
      })
    }
    throw error
  })
  return { ...input, agent }
}
