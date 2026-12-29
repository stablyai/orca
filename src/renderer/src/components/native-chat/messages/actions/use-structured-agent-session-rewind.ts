import { useCallback, useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostRecoversRewindOnSend,
  useStructuredAgentSessionHostRewindsFiles,
  useStructuredAgentSessionHostRewindsJournalOnly
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useChatMemberLimits } from '@/lib/bots/use-bot-member-limit'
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
  const hostRewindsFiles = useStructuredAgentSessionHostRewindsFiles(target)
  const { bot: botReason, chat: memberReason } = useChatMemberLimits(target, sessionId)
  // A Member rewinds the talk of their own chats, never the files it changed.
  const supportsFileRewind = botReason === null && hostRewindsFiles
  const supportsJournalOnlyRewind = useStructuredAgentSessionHostRewindsJournalOnly(target)
  const checkCheckpoint = useCallback(
    (itemId: string, signal?: AbortSignal) =>
      callStructuredAgentSession(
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
      ...(supportsFileRewind ? { checkCheckpoint } : {}),
      supportsJournalOnlyRewind,
      send: ({ itemId, expectedEpoch, restoreFiles }) =>
        write('agentSession.rewind', 'agentSession.rewind', {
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
      sessionId,
      state,
      support,
      supportsFileRewind,
      supportsJournalOnlyRewind,
      target,
      write
    ]
  )
  const rewind = useNativeChatRewind(input)
  const surface = useMemo(
    () =>
      rewind.surface && {
        ...rewind.surface,
        disabledReason: memberReason ?? rewind.surface.disabledReason
      },
    [rewind.surface, memberReason]
  )
  return { ...rewind, surface, memberReason }
}
