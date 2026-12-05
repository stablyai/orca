// The person's card edits on the chat's host: read for the surfaces this chat shows, written a
// moment after typing stops (and at once when the chat closes). A host without the cards
// capability keeps them on this screen only.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { AGENT_SESSION_CARDS_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionReadCardStatesResult } from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-card-state-params'
import { orcaUiSavedStates } from '../../../../../../shared/native-chat/cards/orca-ui-chat-surfaces'
import {
  orcaUiMergeEdits,
  type OrcaUiSavedState,
  type OrcaUiSurfaces
} from '../../../../../../shared/native-chat/cards/orca-ui-surface'
import type { OrcaUiJson } from '../../../../../../shared/native-chat/cards/orca-ui-data-model'
import type { NativeChatVisualOwner } from '../visuals/native-chat-visual-owner'

const WRITE_DELAY_MS = 400
const READ_PAGE = 100
const RETRY_MS = 5000

type Pending = { timer: ReturnType<typeof setTimeout>; flush: () => void; edits: OrcaUiSavedState }

export function useNativeChatCardSavedStates(
  owner: NativeChatVisualOwner | null,
  surfaces: OrcaUiSurfaces,
  madeIn: ReadonlyMap<string, string>
): {
  states: ReadonlyMap<string, OrcaUiSavedState>
  write: (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => void
} {
  const [states, setStates] = useState<ReadonlyMap<string, OrcaUiSavedState>>(new Map())
  const target = owner?.target ?? null
  const sessionId = owner?.sessionId ?? null
  const supported = useRef<Promise<boolean> | null>(null)
  // Surfaces read or being read for this chat; a failed read lets them be asked again.
  const asked = useRef(new Set<string>())
  const pending = useRef(new Map<string, Pending>())
  const madeInRef = useRef(madeIn)
  madeInRef.current = madeIn
  const [readRound, setReadRound] = useState(0)

  useEffect(() => {
    setStates(new Map())
    asked.current = new Set()
    supported.current =
      target && sessionId
        ? structuredAgentSessionHostSupports(target, AGENT_SESSION_CARDS_RUNTIME_CAPABILITY)
        : null
    const writes = pending.current
    return () => {
      // Leaving the chat sends what's still waiting, to the chat it was typed in.
      for (const write of writes.values()) {
        clearTimeout(write.timer)
        write.flush()
      }
      writes.clear()
    }
  }, [target, sessionId])

  // Reads surfaces not asked for yet, a page at a time, until every shown surface has been asked.
  const surfaceIds = useMemo(() => [...surfaces.keys()], [surfaces])
  useEffect(() => {
    const supports = supported.current
    const fresh = surfaceIds.filter((id) => !asked.current.has(id)).slice(0, READ_PAGE)
    if (!target || !sessionId || !supports || fresh.length === 0) {
      return
    }
    fresh.forEach((id) => asked.current.add(id))
    const session = sessionId
    void supports
      .then((ok) =>
        ok
          ? callRuntimeRpc<AgentSessionReadCardStatesResult>(
              target,
              'agentSession.readCardStates',
              {
                sessionId: session,
                surfaceIds: fresh
              }
            )
          : null
      )
      .then((result) => {
        if (!result?.ok) {
          return
        }
        const read = orcaUiSavedStates(result.states)
        setStates((current) => (read.size ? new Map([...current, ...read]) : current))
      })
      .then(
        () => setReadRound((round) => round + 1),
        () => {
          // Asked again a little later: contact may come back.
          fresh.forEach((id) => asked.current.delete(id))
          setTimeout(() => setReadRound((round) => round + 1), RETRY_MS)
        }
      )
  }, [readRound, surfaceIds, target, sessionId])

  // Kept only for surfaces the chat still shows.
  const shown = useMemo(() => {
    const kept = [...states].filter(([id]) => surfaces.has(id))
    return kept.length === states.size ? states : new Map(kept)
  }, [states, surfaces])

  const write = useCallback(
    (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => {
      const supports = supported.current
      const itemId = madeInRef.current.get(surfaceId)
      if (!target || !sessionId || !supports || !itemId) {
        return
      }
      const previous = pending.current.get(surfaceId)
      if (previous) {
        clearTimeout(previous.timer)
      }
      // Edits since the last save travel together, so the host merges all of them.
      const edits = orcaUiMergeEdits(previous?.edits, base, patch)
      const flush = (): void => {
        pending.current.delete(surfaceId)
        void supports
          .then((ok) =>
            ok
              ? callRuntimeRpc(target, 'agentSession.writeCardState', {
                  sessionId,
                  surfaceId,
                  itemId,
                  base: edits.base,
                  patches: edits.patches
                })
              : null
          )
          .catch(() => undefined)
      }
      pending.current.set(surfaceId, { timer: setTimeout(flush, WRITE_DELAY_MS), flush, edits })
    },
    [target, sessionId]
  )
  return useMemo(() => ({ states: shown, write }), [shown, write])
}
