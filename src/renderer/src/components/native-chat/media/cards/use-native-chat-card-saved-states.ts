// The person's card edits on the chat's host: read once per chat, written a moment after typing
// stops. A host without the cards capability keeps them on this screen only.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { AGENT_SESSION_CARDS_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionReadCardStatesResult } from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-card-state-params'
import { orcaUiSavedStates } from '../../../../../../shared/native-chat/cards/orca-ui-chat-surfaces'
import type { OrcaUiSavedState } from '../../../../../../shared/native-chat/cards/orca-ui-surface'
import type { OrcaUiObject } from '../../../../../../shared/native-chat/cards/orca-ui-data-model'
import type { NativeChatVisualOwner } from '../visuals/native-chat-visual-owner'

const WRITE_DELAY_MS = 400

export function useNativeChatCardSavedStates(owner: NativeChatVisualOwner | null): {
  states: ReadonlyMap<string, OrcaUiSavedState>
  write: (surfaceId: string, itemId: string, base: number, dataModel: OrcaUiObject) => void
} {
  const [states, setStates] = useState<ReadonlyMap<string, OrcaUiSavedState>>(new Map())
  const target = owner?.target ?? null
  const sessionId = owner?.sessionId ?? null
  const supported = useRef<Promise<boolean> | null>(null)
  const pending = useRef(new Map<string, ReturnType<typeof setTimeout>>())

  useEffect(() => {
    supported.current = null
    setStates(new Map())
    if (!target || !sessionId) {
      return
    }
    let live = true
    const supports = structuredAgentSessionHostSupports(
      target,
      AGENT_SESSION_CARDS_RUNTIME_CAPABILITY
    )
    supported.current = supports
    void supports
      .then((ok) =>
        ok
          ? callRuntimeRpc<AgentSessionReadCardStatesResult>(
              target,
              'agentSession.readCardStates',
              {
                sessionId
              }
            )
          : null
      )
      .then((result) => {
        if (live && result?.ok) {
          setStates(
            orcaUiSavedStates(
              result.states as { surfaceId: string; base: number; dataModel: OrcaUiObject }[]
            )
          )
        }
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [target, sessionId])

  useEffect(() => {
    const timers = pending.current
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer)
      }
      timers.clear()
    }
  }, [target, sessionId])

  const write = useCallback(
    (surfaceId: string, itemId: string, base: number, dataModel: OrcaUiObject) => {
      const supports = supported.current
      if (!target || !sessionId || !supports) {
        return
      }
      clearTimeout(pending.current.get(surfaceId))
      pending.current.set(
        surfaceId,
        setTimeout(() => {
          pending.current.delete(surfaceId)
          void supports
            .then((ok) =>
              ok
                ? callRuntimeRpc(target, 'agentSession.writeCardState', {
                    sessionId,
                    surfaceId,
                    itemId,
                    base,
                    dataModel
                  })
                : null
            )
            .catch(() => undefined)
        }, WRITE_DELAY_MS)
      )
    },
    [target, sessionId]
  )
  return useMemo(() => ({ states, write }), [states, write])
}
