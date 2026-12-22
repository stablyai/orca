import { extractString } from '../../shared/text/trimmed-string'
import { CODEX_PROFILE_SESSION_OPTION_ID } from '../../shared/agent-launch/startup/codex-profile'
import {
  codexProfileConfigUnderOrca,
  readCodexProfileThreadConfig
} from './structured/launch/codex-profile-thread-config'
import {
  AgentConversationCopyStartError,
  agentConversationCopyRefusal
} from '../native-chat/conversation-adoption/agent-conversation-copy-error'

// thread/fork does not inherit the parent's model; without one the copy is saved and
// later resumed on the config default. The source chat keeps its thread's provider
// (resume and turn/start only override the model), so the fork takes that provider too.
function codexForkModelOverrides(
  selectedModel: string | undefined,
  sourceThread: Record<string, unknown> | null | undefined
): { model?: string; modelProvider?: string } {
  const model = extractString(selectedModel) ?? extractString(sourceThread?.model)
  const modelProvider = extractString(sourceThread?.modelProvider)
  return model ? { model, ...(modelProvider ? { modelProvider } : {}) } : {}
}

/** The fork's model and provider, with the source chat's profile: without its config a fork runs on
 *  the default provider, where Codex does not know the source thread's provider. */
export async function codexForkThreadOverrides(
  codexHome: string,
  options: Readonly<Record<string, string>> | undefined,
  sourceThread: Record<string, unknown> | null | undefined
): Promise<{ model?: string; modelProvider?: string; config?: Record<string, unknown> }> {
  const profile = options?.[CODEX_PROFILE_SESSION_OPTION_ID]
  const config = profile
    ? await readCodexProfileThreadConfig(codexHome, profile).catch((error: Error) => {
        // Same reason a chat start gives for this file; a start error keeps its text on a fork of a fork.
        const refusal = agentConversationCopyRefusal(
          'agent_session_operation_invalid',
          { reason: 'launchPreparationFailed' },
          error.message
        )
        refusal.cause = new AgentConversationCopyStartError(error.message)
        throw refusal
      })
    : undefined
  return {
    ...codexForkModelOverrides(options?.model, sourceThread),
    ...(config ? { config: codexProfileConfigUnderOrca(config, {}) } : {})
  }
}
