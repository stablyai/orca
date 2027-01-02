import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { supportsStructuredAgentSessionContinuationContext } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { buildAgentSessionHandoffContext } from '#shared/native-chat/transcript/agent-session-handoff-context'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'

export type NativeChatSessionContextSource = {
  target: RuntimeClientTarget
  sessionId: string
  worktreeId: string
  epoch: string
  /** Read at the press: the reply may have grown since the pane last drew. */
  readMessages: () => readonly NativeChatMessage[]
}

export async function resolveNativeChatSessionContext({
  target,
  sessionId,
  worktreeId,
  epoch,
  readMessages
}: NativeChatSessionContextSource): Promise<{
  capturedText: string
  transcriptPath?: string
} | null> {
  const messages = readMessages()
  const context = await withTimeout(
    (async () => {
      if (!(await supportsStructuredAgentSessionContinuationContext(target))) {
        return null
      }
      return callStructuredAgentSession(target, 'agentSession.continuationContext', {
        sessionId,
        workspaceId: worktreeId,
        expectedCursor: { epoch, sequence: 0 }
      })
    })(),
    30_000,
    null
  )
  if (context?.status === 'superseded') {
    return null
  }
  return context?.status === 'current' && typeof context.capturedText === 'string'
    ? { capturedText: context.capturedText, transcriptPath: context.transcriptPath }
    : { capturedText: buildAgentSessionHandoffContext(messages) }
}
