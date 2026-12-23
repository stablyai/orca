import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { deleteOrcaChat } from '../native-chat/chat-deletion/orca-chat-delete'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Releases and deletes an ephemeral bot automation run chat after result delivery (#46357). */
export async function deleteBotRunChat(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  await host
    ?.releaseIdleSession(sessionId)
    .catch((error: unknown) => console.warn('[bots] could not release an ephemeral run', error))
  await deleteOrcaChat(runtime, sessionId).catch((error: unknown) =>
    console.warn('[bots] could not delete an ephemeral run chat', error)
  )
}
