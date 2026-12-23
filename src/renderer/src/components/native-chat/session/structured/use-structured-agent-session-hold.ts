// Older hosts need surface hold/release to retire providers on close/hide; chain release after hold to avoid leaking late holds. Keep until the minimum host version ignores both.

import { useEffect, useRef } from 'react'
import { AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { structuredAgentSessionHolderId } from '../../../../../../shared/agent-session/view/structured-agent-session-holder'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { answersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'

export function useStructuredAgentSessionHold(args: {
  sessionId: string
  target: RuntimeClientTarget
  surface: string
  enabled?: boolean
}): void {
  const { enabled = true, sessionId, surface, target } = args
  const skipHold = useRuntimeHostStatusViewSelector(
    enabled && target.kind === 'environment' ? target.environmentId : null,
    (entry) =>
      isRuntimeHostContactRevoked(entry) ||
      lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
        AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY
      ) === true
  )
  // Key by value: callers build targets inline, so identity dependencies would churn holds on every render.
  const targetKey = target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
  const targetRef = useRef(target)
  // Commit the target before holding; discarded renders must not leak targets into later commits.
  useEffect(() => {
    targetRef.current = target
  }, [target])
  useEffect(() => {
    // A host new enough to take shares ignores holds, and its share doesn't take them.
    if (!enabled || skipHold || answersAsTeammateDevice(targetRef.current)) {
      return
    }
    const runtimeTarget = targetRef.current
    const holderId = structuredAgentSessionHolderId(surface)
    const held = callStructuredAgentSession(runtimeTarget, 'agentSession.hold', {
      sessionId,
      holderId
    }).catch((error: unknown) => {
      // The session still reads, and a send restarts the agent itself; this only leaves a trace.
      console.warn('[structured-agent-session] hold failed:', error)
    })
    return () => {
      void held.then(() =>
        callStructuredAgentSession(runtimeTarget, 'agentSession.release', {
          sessionId,
          holderId
        }).catch(() => undefined)
      )
    }
  }, [enabled, sessionId, skipHold, surface, targetKey])
}
