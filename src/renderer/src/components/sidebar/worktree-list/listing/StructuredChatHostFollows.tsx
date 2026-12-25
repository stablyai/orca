// Follows every host the sidebar can list closed chats from: once here, not per virtualized card.
import { useEffect, useRef } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isConnectedRuntimeHostState } from '../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'

export function StructuredChatHostFollows(): null {
  const statuses = useRuntimeStatusByEnvironmentId()
  const releases = useRef(new Map<ExecutionHostId, () => void>())
  useEffect(() => {
    const connected = Array.from(statuses)
      .filter(([, entry]) => isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)))
      .map(([environmentId]) => toRuntimeExecutionHostId(environmentId))
    const wanted = new Set<ExecutionHostId>(
      isPairedWebClientWindow() ? connected : [LOCAL_EXECUTION_HOST_ID, ...connected]
    )
    for (const [id, release] of releases.current) {
      if (!wanted.has(id)) {
        release()
        releases.current.delete(id)
      }
    }
    for (const id of wanted) {
      if (!releases.current.has(id)) {
        const target = structuredAgentSessionTargetForHost(id)
        if (target) {
          releases.current.set(id, getStructuredAgentSessionStatusFeed(target).followPassively())
        }
      }
    }
  }, [statuses])
  useEffect(() => {
    const active = releases.current
    return () => {
      active.forEach((release) => release())
      active.clear()
    }
  }, [])
  return null
}
