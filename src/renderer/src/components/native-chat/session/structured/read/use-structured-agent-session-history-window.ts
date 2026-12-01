import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  LoadNativeChatOlderHistory,
  NativeChatOlderPageResult
} from '../../../viewport/history/native-chat-pagination'
import { readStructuredAgentSessionOlderPage } from './structured-agent-session-older-page-read'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'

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
  const [localState, setLocalState] = useState<StructuredAgentSessionState | null>(null)
  const [localLoadingOlder, setLocalLoadingOlder] = useState(false)
  const [localGeneration, setLocalGeneration] = useState(0)
  const localStateRef = useRef(localState)
  const requestIdRef = useRef(0)
  const inFlightOlderRef = useRef<Promise<NativeChatOlderPageResult> | null>(null)

  useLayoutEffect(() => {
    localStateRef.current = localState
  }, [localState])

  const activeWindow =
    localState !== null && localState.hasNewer && ownerState.epoch === localState.epoch
      ? localState
      : null

  const clearLocal = useCallback((bump: boolean) => {
    requestIdRef.current += 1
    inFlightOlderRef.current = null
    localStateRef.current = null
    setLocalState(null)
    setLocalLoadingOlder(false)
    if (bump) {
      setLocalGeneration((v) => v + 1)
    }
  }, [])

  useEffect(() => {
    if (localState !== null && ownerState.epoch !== localState.epoch) {
      clearLocal(false)
    }
  }, [clearLocal, localState, ownerState.epoch])

  useEffect(() => {
    clearLocal(false)
    return () => {
      requestIdRef.current += 1
      inFlightOlderRef.current = null
    }
  }, [clearLocal, owner, sessionId, target])

  const loadOlder = useCallback<LoadNativeChatOlderHistory>(
    async (find) => {
      if (find?.signal.aborted) {
        return 'superseded'
      }
      const live = owner.getSnapshot().state
      if (find?.returnToLive) {
        clearLocal(true)
        return live.hasNewer || live.status !== 'ready' ? owner.loadOlder(find) : 'applied'
      }
      if (find && find.sequence !== undefined) {
        if (!live.hasNewer && live.items.some((item) => item.itemId === find.entryId)) {
          clearLocal(true)
          return 'applied'
        }
        if (!live.epoch || (!live.hasOlder && !live.hasNewer && !localStateRef.current)) {
          return 'exhausted'
        }
        const requestId = ++requestIdRef.current
        inFlightOlderRef.current = null
        setLocalLoadingOlder(true)
        let fellBackToLive = false
        try {
          const outcome = await readStructuredAgentSessionOlderPage({
            target,
            sessionId,
            getState: () => localStateRef.current ?? owner.getSnapshot().state,
            apply: (action: StructuredAgentSessionAction) => {
              const next =
                action.type === 'history-window' && action.page.hasNewer
                  ? reduceStructuredAgentSession(owner.getSnapshot().state, action)
                  : null
              fellBackToLive ||= next === null
              localStateRef.current = next
              setLocalState(next)
              setLocalGeneration((v) => v + 1)
            },
            shouldStop: () => requestIdRef.current !== requestId || find.signal.aborted,
            find
          })
          return fellBackToLive &&
            !owner.getSnapshot().state.items.some((i) => i.itemId === find.entryId)
            ? await owner.loadOlder(find)
            : outcome
        } finally {
          if (requestIdRef.current === requestId) {
            setLocalLoadingOlder(false)
          }
        }
      }
      const cur = localStateRef.current
      if (!cur || !cur.hasNewer || live.epoch !== cur.epoch) {
        return owner.loadOlder(find)
      }
      if (inFlightOlderRef.current) {
        return inFlightOlderRef.current
      }
      const requestId = ++requestIdRef.current
      setLocalLoadingOlder(true)
      const promise = readStructuredAgentSessionOlderPage({
        target,
        sessionId,
        getState: () => localStateRef.current ?? owner.getSnapshot().state,
        apply: (action) =>
          setLocalState((prev) => {
            if (!prev?.hasNewer) {
              return prev
            }
            const next = reduceStructuredAgentSession(prev, action)
            localStateRef.current = next
            return next
          }),
        shouldStop: () => requestIdRef.current !== requestId
      }).finally(() => {
        if (requestIdRef.current === requestId) {
          inFlightOlderRef.current = null
          setLocalLoadingOlder(false)
        }
      })
      inFlightOlderRef.current = promise
      return promise
    },
    [clearLocal, owner, sessionId, target]
  )

  const state = useMemo<StructuredAgentSessionState>(
    () =>
      activeWindow
        ? {
            ...ownerState,
            items: activeWindow.items,
            submissions: activeWindow.submissions,
            hasOlder: activeWindow.hasOlder,
            hasNewer: true,
            retainedOwnItemLimit: activeWindow.retainedOwnItemLimit,
            retainedItemCap: activeWindow.retainedItemCap
          }
        : ownerState,
    [activeWindow, ownerState]
  )

  return {
    state,
    inHistoryWindow: activeWindow !== null,
    loadingOlder:
      activeWindow !== null ? localLoadingOlder : localLoadingOlder || ownerLoadingOlder,
    olderHistoryGeneration: ownerGeneration + localGeneration,
    loadOlder
  }
}
