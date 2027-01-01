import { useEffect, useState } from 'react'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  ORCHESTRATION_SESSION_WORKERS_METHOD,
  type OrchestrationSessionWorker
} from '#shared/orchestration-session-workers'
import { useNativeChatWorkers } from '../native-chat-workers-context'

/** A worker this chat started: from its feed, or asked of the host once too old for it. */
export function useChatWorker(dispatchId: string): OrchestrationSessionWorker | undefined {
  const feed = useNativeChatWorkers()
  const owner = useNativeChatVisualOwner()
  const session = owner?.sessionId
  const target = owner?.target
  const [older, setOlder] = useState<OrchestrationSessionWorker>()
  const listed = feed.find((worker) => worker.dispatchId === dispatchId)
  // An empty feed has not loaded yet, or the chat has no workers.
  const missing = feed.length > 0 && !listed

  useEffect(() => {
    if (!missing || !session || !target) {
      return
    }
    let current = true
    callRuntimeRpc(
      target,
      ORCHESTRATION_SESSION_WORKERS_METHOD,
      { session, query: dispatchId },
      { suppressFeatureInteraction: true }
    ).then(
      ({ workers }) => {
        if (current) {
          setOlder(workers.find((worker) => worker.dispatchId === dispatchId))
        }
      },
      // The name stays words; the link asks again when it next mounts.
      () => {}
    )
    return () => {
      current = false
    }
  }, [missing, session, target, dispatchId])

  return listed ?? (older?.dispatchId === dispatchId ? older : undefined)
}
