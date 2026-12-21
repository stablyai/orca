import { useEffect, useState } from 'react'
import { readLocalFailureLaunchedAccountId } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** The saved account the chat's not-signed-in turn ran on, asked of the host because the transcript
 *  never carries account ids; null until it answers, or when it recorded none. */
export function useNativeChatFailedTurnAccountId(input: {
  agent: string
  sessionId: string
  target: RuntimeClientTarget
  account: AgentSessionAccountKind | undefined
  failedItemId?: string
}): string | null {
  const { sessionId } = input
  const itemId =
    input.target.kind === 'local' &&
    input.account === 'managed' &&
    (input.agent === 'claude' || input.agent === 'codex')
      ? input.failedItemId
      : undefined
  const [answer, setAnswer] = useState<{
    sessionId: string
    itemId: string
    accountId: string | null
  } | null>(null)
  useEffect(() => {
    if (itemId === undefined) {
      return
    }
    let cancelled = false
    void readLocalFailureLaunchedAccountId(sessionId, itemId).then(
      (accountId) => {
        if (!cancelled) {
          setAnswer({ sessionId, itemId, accountId })
        }
      },
      () => {}
    )
    return () => {
      cancelled = true
    }
  }, [sessionId, itemId])
  return answer?.sessionId === sessionId && answer.itemId === itemId ? answer.accountId : null
}
