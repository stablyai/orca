import { useCallback, useEffect, useState } from 'react'
import type { AgentSessionContextReportResult } from '../../../../../shared/agent-session/conversation-context/agent-session-context-details'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'

/** One read per opening, and one per retry; null while it runs. */
export function useNativeChatContextReport(
  sessionId: string,
  target: RuntimeClientTarget
): { result: AgentSessionContextReportResult | null; retry: () => void } {
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState<{
    attempt: number
    result: AgentSessionContextReportResult
  } | null>(null)
  useEffect(() => {
    let live = true
    void callStructuredAgentSession<AgentSessionContextReportResult>(
      target,
      'agentSession.contextReport',
      { sessionId }
    )
      .catch(() => ({ status: 'failed' as const }))
      .then((result) => {
        if (live) {
          setAnswer({ attempt, result })
        }
      })
    return () => {
      live = false
    }
  }, [attempt, sessionId, target])
  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  return { result: answer?.attempt === attempt ? answer.result : null, retry }
}
