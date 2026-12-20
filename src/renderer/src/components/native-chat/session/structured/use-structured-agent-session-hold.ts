// Older hosts need surface hold/release to retire providers on close/hide; chain release after hold to avoid leaking late holds. Skip both once the host is verified to advertise subscribe-installs-host.v1.

import { useEffect, useRef } from 'react'
import { AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { structuredAgentSessionHolderId } from '../../../../../../shared/agent-session/view/structured-agent-session-holder'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { answersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

type HoldPolicy = 'hold' | 'skip'

export function useStructuredAgentSessionHold(args: {
  sessionId: string
  target: RuntimeClientTarget
  surface: string
  enabled?: boolean
}): void {
  const { enabled = true, sessionId, surface, target } = args
  // Key by value: callers build targets inline, so identity dependencies would churn holds on every render.
  const targetKey = target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
  const targetRef = useRef(target)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  // Observe cached remote status with zero extra probes: skip only when proven modern or revoked,
  // and keep legacy hold/release conservatively while a valid host's status is still unknown.
  const remotePolicy = useRuntimeHostStatusViewSelector(
    enabled ? environmentId : null,
    (entry): HoldPolicy => {
      if (isRuntimeHostContactRevoked(entry)) {
        return 'skip'
      }
      const status = lastVerifiedRuntimeStatus(entry)
      return status?.capabilities?.includes(
        AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY
      )
        ? 'skip'
        : 'hold'
    }
  )
  const localSupport = useStructuredAgentSessionHostCapabilityState(
    enabled && target.kind === 'local' ? target : null,
    AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY,
    true
  )
  const holdPolicy: HoldPolicy =
    environmentId !== null ? remotePolicy : localSupport === 'supported' ? 'skip' : 'hold'
  // Commit the target before holding; discarded renders must not leak targets into later commits.
  useEffect(() => {
    targetRef.current = target
  }, [target])
  useEffect(() => {
    // Modern hosts install the structured host on subscribe, and shared/revoked hosts take no hold.
    if (!enabled || holdPolicy === 'skip' || answersAsTeammateDevice(targetRef.current)) {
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
  }, [enabled, holdPolicy, sessionId, surface, targetKey])
}
