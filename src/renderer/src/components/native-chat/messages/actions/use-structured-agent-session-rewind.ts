import { useCallback, useMemo } from 'react'
import type {
  AgentSessionRewindCheckpointAvailability,
  AgentSessionRewindResult
} from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostRecoversRewindOnSend,
  useStructuredAgentSessionHostRewindsCompaction,
  useStructuredAgentSessionHostRewindsFiles
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { StructuredAgentSessionWrite } from '../../session/structured/writes/use-structured-agent-session-mutate'
import { useNativeChatRewind, type RewindInput } from './use-native-chat-rewind'
import type { NativeChatRewindHost } from './use-native-chat-rewind-host'

/** The rewind a structured session's user rows offer, sent through the session's own writes. */
export function useStructuredAgentSessionRewind(
  args: Omit<RewindInput, keyof NativeChatRewindHost | 'send'> &
    NativeChatRewindHost & { target: RuntimeClientTarget; write: StructuredAgentSessionWrite }
) {
  const {
    blocked,
    capturePresentation,
    composerScopeKey,
    contextFloor,
    hostBlockedReason,
    isVisible,
    onMessageReturned,
    sessionId,
    state,
    target,
    write
  } = args
  // Offer rewind only when the host can settle an uncertain result on the next send; unknown capability must hide it.
  const support = useStructuredAgentSessionHostRecoversRewindOnSend(target)
    ? args.support
    : undefined
  const supportsFileRewind = useStructuredAgentSessionHostRewindsFiles(target)
  const rewindsCompaction = useStructuredAgentSessionHostRewindsCompaction(target)
  const checkCheckpoint = useCallback(
    (itemId: string, signal?: AbortSignal) =>
      callStructuredAgentSession<AgentSessionRewindCheckpointAvailability>(
        target,
        'agentSession.rewindCheckpoint',
        { sessionId, itemId },
        signal ? { signal, abortableLocal: true } : undefined
      ),
    [sessionId, target]
  )
  const input = useMemo<RewindInput>(
    () => ({
      sessionId,
      // A local chat and a paired host's can share a session id.
      conversationKey: JSON.stringify([structuredAgentSessionHostKey(target), sessionId]),
      capturePresentation,
      composerScopeKey,
      contextFloor,
      onMessageReturned,
      isVisible,
      hostBlockedReason: hostBlockedReason ?? undefined,
      state,
      support,
      blocked,
      rewindsCompaction,
      ...(supportsFileRewind ? { checkCheckpoint } : {}),
      send: ({ itemId, expectedEpoch, restoreFiles }) =>
        write<AgentSessionRewindResult>('agentSession.rewind', 'agentSession.rewind', {
          itemId,
          expectedEpoch,
          ...(supportsFileRewind && restoreFiles !== undefined ? { restoreFiles } : {})
        })
    }),
    [
      blocked,
      capturePresentation,
      checkCheckpoint,
      composerScopeKey,
      contextFloor,
      hostBlockedReason,
      isVisible,
      onMessageReturned,
      rewindsCompaction,
      sessionId,
      state,
      support,
      supportsFileRewind,
      target,
      write
    ]
  )
  return useNativeChatRewind(input)
}
