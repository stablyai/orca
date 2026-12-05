// The person's card edits on the chat's host: read for the surfaces this chat shows, written a
// moment after typing stops (and at once when the chat closes). Edits wait for the first read to
// say whether the host keeps them; one that refuses (older, or a relay without it) keeps them on
// this screen only.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { orcaUiSavedStates } from '../../../../../src/shared/native-chat/cards/orca-ui-chat-surfaces'
import {
  orcaUiMergeEdits,
  type OrcaUiSavedState,
  type OrcaUiSurfaces
} from '../../../../../src/shared/native-chat/cards/orca-ui-surface'
import type { OrcaUiJson } from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'
import type { AgentSessionReadCardStatesResult } from '../../../../../src/shared/rpc-contract/structured-agent-session/agent-session-card-state-params'
import { callAgentSession } from '../agent-session/mobile-structured-agent-session-rpc'
import { RpcRefusedError } from '../../../transport/rpc/rpc-refused-error'
import type { MobileNativeChatVisualSource } from '../visual/mobile-native-chat-visual-read'

const WRITE_DELAY_MS = 400
const READ_PAGE = 100
const RETRY_MS = 5000

type Pending = { timer: ReturnType<typeof setTimeout>; flush: () => void; edits: OrcaUiSavedState }

export function useMobileNativeChatCardSavedStates(
  source: MobileNativeChatVisualSource | null,
  surfaces: OrcaUiSurfaces,
  madeIn: ReadonlyMap<string, string>
) {
  const [states, setStates] = useState<ReadonlyMap<string, OrcaUiSavedState>>(new Map())
  const asked = useRef(new Set<string>())
  const pending = useRef(new Map<string, Pending>())
  // Whether this host keeps edits: settled by the first read's answer.
  const keeps = useRef<{ promise: Promise<boolean>; settle: (keeps: boolean) => void } | null>(null)
  const madeInRef = useRef(madeIn)
  madeInRef.current = madeIn
  const [readRound, setReadRound] = useState(0)

  useEffect(() => {
    setStates(new Map())
    asked.current = new Set()
    let settle: (value: boolean) => void = () => undefined
    const promise = new Promise<boolean>((resolve) => {
      settle = resolve
    })
    keeps.current = source ? { promise, settle } : null
    const writes = pending.current
    return () => {
      // Leaving the chat sends what's still waiting, to the chat it was typed in.
      for (const write of writes.values()) {
        clearTimeout(write.timer)
        write.flush()
      }
      writes.clear()
    }
  }, [source])

  const surfaceIds = useMemo(() => [...surfaces.keys()], [surfaces])
  useEffect(() => {
    const fresh = surfaceIds.filter((id) => !asked.current.has(id)).slice(0, READ_PAGE)
    const host = keeps.current
    if (!source || !host || fresh.length === 0) {
      return
    }
    fresh.forEach((id) => asked.current.add(id))
    callAgentSession<AgentSessionReadCardStatesResult>(
      source.client,
      'agentSession.readCardStates',
      {
        sessionId: source.sessionId,
        surfaceIds: fresh
      }
    ).then(
      (result) => {
        host.settle(result?.ok === true)
        if (result?.ok) {
          const read = orcaUiSavedStates(result.states)
          setStates((current) => (read.size ? new Map([...current, ...read]) : current))
        }
        setReadRound((round) => round + 1)
      },
      (error: unknown) => {
        // A refusal means an older host (or relay); anything else is asked again a little later.
        if (error instanceof RpcRefusedError) {
          host.settle(false)
          return
        }
        fresh.forEach((id) => asked.current.delete(id))
        setTimeout(() => setReadRound((round) => round + 1), RETRY_MS)
      }
    )
  }, [readRound, source, surfaceIds])

  const shown = useMemo(() => {
    const kept = [...states].filter(([id]) => surfaces.has(id))
    return kept.length === states.size ? states : new Map(kept)
  }, [states, surfaces])

  const write = useCallback(
    (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => {
      const itemId = madeInRef.current.get(surfaceId)
      const host = keeps.current
      if (!source || !host || !itemId) {
        return
      }
      const previous = pending.current.get(surfaceId)
      if (previous) {
        clearTimeout(previous.timer)
      }
      const edits = orcaUiMergeEdits(previous?.edits, base, patch)
      const flush = (): void => {
        pending.current.delete(surfaceId)
        void host.promise.then((ok) =>
          ok
            ? callAgentSession(source.client, 'agentSession.writeCardState', {
                sessionId: source.sessionId,
                surfaceId,
                itemId,
                base: edits.base,
                patches: edits.patches
              }).catch(() => undefined)
            : undefined
        )
      }
      pending.current.set(surfaceId, { timer: setTimeout(flush, WRITE_DELAY_MS), flush, edits })
    },
    [source]
  )
  return useMemo(() => ({ states: shown, write }), [shown, write])
}
