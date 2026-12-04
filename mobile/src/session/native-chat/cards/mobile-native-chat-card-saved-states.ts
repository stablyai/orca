// The person's card edits on the chat's host: read for the surfaces this chat shows, written a
// moment after typing stops (and at once when the chat closes). A host that refuses the read
// (older, or a relay without it) keeps edits on this screen only.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { orcaUiSavedStates } from '../../../../../src/shared/native-chat/cards/orca-ui-chat-surfaces'
import type {
  OrcaUiSavedState,
  OrcaUiSurfaces
} from '../../../../../src/shared/native-chat/cards/orca-ui-surface'
import type { OrcaUiObject } from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'
import type { AgentSessionReadCardStatesResult } from '../../../../../src/shared/rpc-contract/structured-agent-session/agent-session-card-state-params'
import { callAgentSession } from '../agent-session/mobile-structured-agent-session-rpc'
import type { MobileNativeChatVisualSource } from '../visual/mobile-native-chat-visual-read'

const WRITE_DELAY_MS = 400
const READ_PAGE = 100

type Pending = { timer: ReturnType<typeof setTimeout>; flush: () => void; changed: string[] }

export function useMobileNativeChatCardSavedStates(
  source: MobileNativeChatVisualSource | null,
  surfaces: OrcaUiSurfaces,
  madeIn: ReadonlyMap<string, string>
) {
  const [states, setStates] = useState<ReadonlyMap<string, OrcaUiSavedState>>(new Map())
  const [saves, setSaves] = useState(false)
  const asked = useRef(new Set<string>())
  const pending = useRef(new Map<string, Pending>())
  const madeInRef = useRef(madeIn)
  madeInRef.current = madeIn

  useEffect(() => {
    setStates(new Map())
    setSaves(false)
    asked.current = new Set()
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
    if (!source || fresh.length === 0) {
      return
    }
    fresh.forEach((id) => asked.current.add(id))
    let live = true
    callAgentSession<AgentSessionReadCardStatesResult>(
      source.client,
      'agentSession.readCardStates',
      {
        sessionId: source.sessionId,
        surfaceIds: fresh
      }
    )
      .then((result) => {
        if (live && result?.ok) {
          setSaves(true)
          const read = orcaUiSavedStates(
            result.states as { surfaceId: string; base: number; dataModel: OrcaUiObject }[]
          )
          setStates((current) => (read.size ? new Map([...current, ...read]) : current))
        }
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [source, surfaceIds])

  const write = useCallback(
    (surfaceId: string, base: number, dataModel: OrcaUiObject, changed: string[]) => {
      const itemId = madeInRef.current.get(surfaceId)
      if (!source || !saves || !itemId) {
        return
      }
      const previous = pending.current.get(surfaceId)
      if (previous) {
        clearTimeout(previous.timer)
      }
      const allChanged = [...new Set([...(previous?.changed ?? []), ...changed])]
      const flush = (): void => {
        pending.current.delete(surfaceId)
        void callAgentSession(source.client, 'agentSession.writeCardState', {
          sessionId: source.sessionId,
          surfaceId,
          itemId,
          base,
          dataModel,
          changed: allChanged.slice(0, 64)
        }).catch(() => undefined)
      }
      pending.current.set(surfaceId, {
        timer: setTimeout(flush, WRITE_DELAY_MS),
        flush,
        changed: allChanged
      })
    },
    [saves, source]
  )
  return useMemo(() => ({ states, write }), [states, write])
}
