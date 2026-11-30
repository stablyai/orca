import { useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runNativeChatFind } from './native-chat-find-transport'
import type { NativeChatFindSearch } from './use-native-chat-host-find'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'

export function useStructuredNativeChatFind(
  target: RuntimeClientTarget,
  sessionId: string,
  cursor: AgentJournalCursor | null
): NativeChatFindSearch {
  const environmentId = target.kind === 'environment' ? target.environmentId : undefined
  const run = useMemo<NativeChatFindSearch['run']>(
    () => (input, signal) =>
      runNativeChatFind(
        environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
        { method: 'agentSession.find', params: { sessionId, input } },
        signal
      ),
    [environmentId, sessionId]
  )
  return { run, revision: cursor && `${cursor.epoch}:${cursor.sequence}` }
}
