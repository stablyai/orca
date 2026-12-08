import { useCallback, useMemo } from 'react'
import type {
  AgentSessionRewindCheckpointAvailability,
  AgentSessionRewindResult
} from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostRecoversRewindOnSend,
  useStructuredAgentSessionHostRewindsFiles
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { StructuredAgentSessionWrite } from '../../session/structured/writes/use-structured-agent-session-mutate'
import { useNativeChatRewind, type RewindInput } from './use-native-chat-rewind'
import type { NativeChatRewindHost } from './use-native-chat-rewind-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { NativeChatCheckpointClient } from './native-chat-rewind-files'
import type {
  AgentSessionCheckpointPreview,
  AgentSessionCheckpointRestoreResult
} from '../../../../../../shared/agent-session/lifecycle/agent-session-checkpoint'

/** A large worktree's restore hashes every file once; don't cut it off mid-write. */
const CHECKPOINT_RESTORE_TIMEOUT_MS = 120_000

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
  const checkpoints = useMemo<NativeChatCheckpointClient>(
    () => ({
      preview: (itemId) =>
        callRuntimeRpc<AgentSessionCheckpointPreview>(target, 'agentSession.checkpointPreview', {
          sessionId,
          itemId
        }),
      restore: (itemId) =>
        callRuntimeRpc<AgentSessionCheckpointRestoreResult>(
          target,
          'agentSession.checkpointRestore',
          { sessionId, itemId },
          { timeoutMs: CHECKPOINT_RESTORE_TIMEOUT_MS }
        ),
      undo: (undoId) =>
        callRuntimeRpc<AgentSessionCheckpointRestoreResult>(
          target,
          'agentSession.checkpointUndo',
          { sessionId, undoId },
          { timeoutMs: CHECKPOINT_RESTORE_TIMEOUT_MS }
        )
    }),
    [sessionId, target]
  )
  const supportsFileRewind = useStructuredAgentSessionHostRewindsFiles(target)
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
      checkpoints,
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
      checkpoints,
      capturePresentation,
      checkCheckpoint,
      composerScopeKey,
      contextFloor,
      hostBlockedReason,
      isVisible,
      onMessageReturned,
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
