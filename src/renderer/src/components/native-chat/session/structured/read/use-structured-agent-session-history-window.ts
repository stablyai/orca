import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  LoadNativeChatOlderHistory,
  NativeChatOlderPageResult
} from '../../../viewport/history/native-chat-pagination'
import { readStructuredAgentSessionOlderPage } from './structured-agent-session-older-page-read'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'

type Read = {
  scope: object
  controller: AbortController
  promise?: Promise<NativeChatOlderPageResult>
}
/** Owns per-pane historical Find windows without mutating the shared live owner. */
export function useStructuredAgentSessionHistoryWindow({
  sessionId,
  target,
  owner,
  ownerState,
  ownerLoadingOlder,
  ownerGeneration
}: {
  sessionId: string
  target: RuntimeClientTarget
  owner: StructuredAgentSessionReadOwner
  ownerState: StructuredAgentSessionState
  ownerLoadingOlder: boolean
  ownerGeneration: number
}) {
  const epoch = ownerState.epoch
  const scope = useMemo(
    () => ({ owner, sessionId, target, epoch }),
    [owner, sessionId, target, epoch]
  )
  const [scoped, setScoped] = useState<{
    scope: object
    state: StructuredAgentSessionState
  } | null>(null)
  const [loading, setLoading] = useState<object | null>(null)
  const [generation, setGeneration] = useState(0)
  const local = useRef<typeof scoped>(null)
  const inFlight = useRef<Read | null>(null)
  const window = scoped?.scope === scope && scoped.state.hasNewer ? scoped.state : null
  useEffect(
    () => () => {
      if (inFlight.current?.scope === scope) {
        inFlight.current.controller.abort()
      }
    },
    [scope]
  )
  const clearLocal = useCallback(() => {
    inFlight.current?.controller.abort()
    inFlight.current = null
    local.current = null
    setScoped(null)
    setLoading(null)
    setGeneration((n) => n + 1)
  }, [])
  const trimHistory = useCallback(() => {
    clearLocal()
    owner.trimHistory()
  }, [clearLocal, owner])
  const loadOlder = useCallback<LoadNativeChatOlderHistory>(
    async (find) => {
      if (find?.signal.aborted) {
        return 'superseded'
      }
      const live = owner.getSnapshot().state
      const getLocal = () => (local.current?.scope === scope ? local.current.state : null)
      const history = find?.sequence === undefined ? getLocal() : null
      const jumping = find?.sequence !== undefined
      if (
        find?.returnToLive ||
        (jumping && !live.hasNewer && live.items.some((item) => item.itemId === find.entryId))
      ) {
        clearLocal()
        if (!find.returnToLive || (!live.hasNewer && live.status === 'ready')) {
          return 'applied'
        }
      }
      if (!find && !history) {
        return owner.loadOlder()
      }
      if (!find && inFlight.current?.promise && !inFlight.current.controller.signal.aborted) {
        return inFlight.current.promise
      }
      inFlight.current?.controller.abort()
      const read: Read = { scope, controller: new AbortController() }
      inFlight.current = read
      const signal = find
        ? AbortSignal.any([find.signal, read.controller.signal])
        : read.controller.signal
      const anchored = find && { ...find, signal }
      if (find?.returnToLive || (!jumping && !history)) {
        setLoading(null)
        return owner.loadOlder(anchored)
      }
      if (jumping && (!live.epoch || (!live.hasOlder && !live.hasNewer && !getLocal()))) {
        setLoading(null)
        return 'exhausted'
      }
      setLoading(scope)
      let fellBackToLive = false
      read.promise = readStructuredAgentSessionOlderPage({
        target,
        sessionId,
        getState: () => getLocal() ?? owner.getSnapshot().state,
        apply: (action) => {
          const state = jumping ? owner.getSnapshot().state : getLocal()
          const next =
            state && (!jumping || (action.type === 'history-window' && action.page.hasNewer))
              ? reduceStructuredAgentSession(state, action)
              : null
          fellBackToLive = jumping && !next
          local.current = next ? { scope, state: next } : null
          setScoped(local.current)
          if (jumping) {
            setGeneration((n) => n + 1)
          }
        },
        shouldStop: () =>
          signal.aborted ||
          inFlight.current !== read ||
          owner.getSnapshot().state.epoch !== live.epoch,
        signal,
        find: jumping ? anchored : undefined
      })
        .then((outcome) =>
          fellBackToLive &&
          anchored &&
          !owner.getSnapshot().state.items.some((item) => item.itemId === anchored.entryId)
            ? owner.loadOlder(anchored)
            : outcome
        )
        .finally(() => {
          if (inFlight.current === read && !read.controller.signal.aborted) {
            inFlight.current = null
            setLoading(null)
          }
        })
      return read.promise
    },
    [clearLocal, owner, scope, sessionId, target]
  )
  const state = useMemo(
    () =>
      window
        ? {
            ...ownerState,
            items: window.items,
            submissions: window.submissions,
            hasOlder: window.hasOlder,
            hasNewer: true,
            retainedOwnItemLimit: window.retainedOwnItemLimit,
            retainedItemCap: window.retainedItemCap
          }
        : ownerState,
    [window, ownerState]
  )
  return {
    state,
    inHistoryWindow: window !== null,
    loadingOlder: loading === scope || (!window && ownerLoadingOlder),
    olderHistoryGeneration: ownerGeneration + generation,
    loadOlder,
    trimHistory
  }
}
