import { useContext, useEffect, useRef } from 'react'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { WorkspacePeerContext } from '../navigation/workspace-peer-route'

export type SessionScreenHandlers = {
  onResumedTerminal: (handle: string) => void
}

// The session keeps its own tab pick over host snapshots, so a screen pushed over it must hand resumed terminals to it.
// A stack per key: the same worktree's session can be pushed twice; the top one owns them.
const handlersBySession = new Map<string, SessionScreenHandlers[]>()

function sessionKey(
  hostId: string,
  executionHost: string | undefined,
  worktreeId: string,
  peer: string | undefined
): string {
  return JSON.stringify([hostId, executionHost ?? null, worktreeId, peer ?? null])
}

export function useProvideSessionScreenHandlers(
  hostId: string,
  worktreeId: string,
  current: SessionScreenHandlers
): void {
  const executionHost = useWorkspaceExecutionHost()
  const peer = useContext(WorkspacePeerContext)?.expectedPeerFingerprint
  const { onResumedTerminal } = current
  const latestRef = useRef(current)
  useEffect(() => {
    latestRef.current = { onResumedTerminal }
  }, [onResumedTerminal])
  // Register once per mount so a lower session's new callbacks cannot jump it above the visible one.
  useEffect(() => {
    const key = sessionKey(hostId, executionHost, worktreeId, peer)
    const handlers: SessionScreenHandlers = {
      onResumedTerminal: (handle) => latestRef.current.onResumedTerminal(handle)
    }
    handlersBySession.set(key, [...(handlersBySession.get(key) ?? []), handlers])
    return () => {
      const remaining = (handlersBySession.get(key) ?? []).filter((entry) => entry !== handlers)
      if (remaining.length > 0) {
        handlersBySession.set(key, remaining)
      } else {
        handlersBySession.delete(key)
      }
    }
  }, [executionHost, hostId, worktreeId, peer])
}

export function useSessionScreenHandlers(
  hostId: string | undefined,
  worktreeId: string | undefined
): SessionScreenHandlers | undefined {
  const executionHost = useWorkspaceExecutionHost()
  const peer = useContext(WorkspacePeerContext)?.expectedPeerFingerprint
  return hostId && worktreeId
    ? handlersBySession.get(sessionKey(hostId, executionHost, worktreeId, peer))?.at(-1)
    : undefined
}
