import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AGENT_SESSION_WORKFLOW_AGENT_TRANSCRIPT_METHOD } from '../../../../../shared/agent-session/background-tasks/agent-session-workflow-agent-transcript'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'

const LIVE_READ_MS = 2_000
const MAX_RETRY_MS = 32_000

type Read = {
  key: string
  status: 'loading' | 'ready' | 'missing' | 'error'
  messages: readonly NativeChatMessage[]
  hasMore: boolean
  /** The last re-read failed, so these rows may be behind. */
  stale?: boolean
}

/** The open agent's transcript from the host that runs the chat, re-read while the agent works. */
export function useNativeChatWorkflowAgentTranscript(input: {
  target: RuntimeClientTarget
  sessionId: string
  agentId: string
  working: boolean
  isVisible: boolean
}): Read & { retry: () => void } {
  const { target, sessionId, agentId, working, isVisible } = input
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const key = JSON.stringify([environmentId, sessionId, agentId])
  const [read, setRead] = useState<Read | null>(null)
  // A dropped connection must not leave a finished agent unreadable for good.
  const live = working || (read?.key === key && (read.status === 'error' || read.stale === true))
  const workingRef = useRef(working)
  useEffect(() => {
    workingRef.current = working
  }, [working])
  const retryRef = useRef<(() => void) | null>(null)
  const retry = useCallback(() => retryRef.current?.(), [])
  useEffect(() => {
    if (!isVisible) {
      return undefined
    }
    let stopped = false
    let reading = false
    let revision: string | undefined
    let retryMs = LIVE_READ_MS
    let retryAt = 0
    const load = async (): Promise<void> => {
      try {
        const result = await callRuntimeRpc(
          environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
          AGENT_SESSION_WORKFLOW_AGENT_TRANSCRIPT_METHOD,
          { sessionId, agentId, ...(revision ? { revision } : {}) },
          { background: true }
        )
        if (stopped) {
          return
        }
        if (result.status === 'unchanged') {
          setRead(freshRead)
          return
        }
        if (result.status === 'read') {
          revision = result.revision
          const { messages, hasMore } = result
          setRead({ key, status: 'ready', messages, hasMore })
          return
        }
        setRead((held) => settledRead(held, key, 'missing'))
      } catch {
        if (!stopped) {
          setRead((held) => settledRead(held, key, 'error'))
        }
      }
    }
    const read = (): void => {
      if (reading) {
        return
      }
      reading = true
      void load().finally(() => {
        reading = false
        if (workingRef.current) {
          resetBackoff()
          return
        }
        // Half a tick early, so a read's own time does not cost a whole extra tick.
        retryAt = performance.now() + retryMs - LIVE_READ_MS / 2
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
      })
    }
    const resetBackoff = (): void => {
      retryMs = LIVE_READ_MS
      retryAt = 0
    }
    // A finished agent is only re-read after a failure, which may be permanent.
    const poll = (): void => {
      if (workingRef.current || performance.now() >= retryAt) {
        read()
      }
    }
    const readNow = (): void => {
      resetBackoff()
      read()
    }
    retryRef.current = readNow
    // Registered before the interval, whose own focus catch-up then polls at once.
    window.addEventListener('focus', resetBackoff)
    const stop = live
      ? installWindowVisibilityInterval({
          run: poll,
          runOnVisible: readNow,
          intervalMs: LIVE_READ_MS,
          slowWhileUnfocused: true
        })
      : read()
    return () => {
      stopped = true
      retryRef.current = null
      window.removeEventListener('focus', resetBackoff)
      stop?.()
    }
  }, [agentId, environmentId, isVisible, key, sessionId, live])
  return read?.key === key
    ? { ...read, retry }
    : { key, status: 'loading', messages: [], hasMore: false, retry }
}

/** Drops the mark a failed re-read left; the same object when there is none. */
function freshRead(held: Read | null): Read | null {
  return held?.stale ? { ...held, stale: undefined } : held
}

/** A failed re-read keeps the rows already shown. */
function settledRead(held: Read | null, key: string, status: 'missing' | 'error'): Read {
  return held?.key === key && held.status === 'ready'
    ? held.stale || status === 'missing'
      ? held
      : { ...held, stale: true }
    : { key, status, messages: [], hasMore: false }
}
