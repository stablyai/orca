import { homedir } from 'node:os'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { AgentConversationCopyError } from '../../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { ZcodeChatCredentials } from '../credentials/zcode-chat-credentials'
import {
  copyZcodeConversation,
  forkZcodeForRewind,
  ZcodeConversationCopyRefusedError
} from '../conversation/zcode-conversation-copy'

// Fork-to-new-chat and rewind-by-fork both resolve against persisted zcode sessions over a
// disposable backend, so they work with a live child or at rest. Anchors are the provider's own
// input message ids; `session/messages` matches them against the session's cold history.

/** The plan credentials runtime-header asks are answered with; null declines them. */
type ZcodeForkDeps = {
  resolveChatCredentials: () => Promise<ZcodeChatCredentials | null>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
}

export async function zcodeCopyConversation(
  deps: ZcodeForkDeps,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['copyConversation']>>[0]
): ReturnType<NonNullable<StructuredAgentSessionAdapter['copyConversation']>> {
  const anchor = input.checkpoint?.rootMessage ?? input.checkpoint?.throughMessage
  return copyZcodeConversation({
    environment: (await deps.resolveEnvironment?.()) ?? process.env,
    commandSettings: deps.resolveCommandSettings?.(),
    credentials: await deps.resolveChatCredentials(),
    providerSessionId: anchor?.sessionId ?? input.providerSessionId,
    throughMessageId: anchor?.uuid ?? null,
    ...(input.signal ? { signal: input.signal } : {})
  }).catch((error: unknown) => {
    throw new AgentConversationCopyError(
      error instanceof ZcodeConversationCopyRefusedError
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error)
    )
  })
}

export async function zcodeForkForRewind(
  deps: ZcodeForkDeps,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['forkForRewind']>>[0]
): ReturnType<NonNullable<StructuredAgentSessionAdapter['forkForRewind']>> {
  return forkZcodeForRewind({
    environment: (await deps.resolveEnvironment?.()) ?? process.env,
    commandSettings: deps.resolveCommandSettings?.(),
    credentials: await deps.resolveChatCredentials(),
    providerSessionId: input.beforeMessage.sessionId,
    cutMessageId: input.beforeMessage.uuid,
    // The fork replaces the session the chat holds — the chain head, even when the cut rides a
    // retained ancestor row whose session differs from that head.
    replacesSessionId:
      agentSessionProviderHandleChainHead(input.record.providerHandleChain)?.handle.nativeId ??
      input.beforeMessage.sessionId,
    workspaceCwd: input.record.launchDirectory ?? homedir()
  })
}
