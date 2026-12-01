import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  LoadNativeChatOlderHistory,
  NativeChatFindHistoryRequest,
  NativeChatOlderPageResult
} from '../../../viewport/history/native-chat-pagination'
import { readStructuredAgentSessionOlderPage } from './structured-agent-session-older-page-read'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'

type ScopedWindow = {
  owner: StructuredAgentSessionReadOwner
  sessionId: string
  epoch: string
  state: StructuredAgentSessionState
}

async function runPaneFindWindowRead(args: {
  target: RuntimeClientTarget
  sessionId: string
  owner: StructuredAgentSessionReadOwner
  find: NativeChatFindHistoryRequest
  requestId: number
  isCurrent: () => boolean
  getLocalState: () => StructuredAgentSessionState | null
  setLocalWindow: (next: StructuredAgentSessionState | null) => void
  onDone: () => void
}): Promise<NativeChatOlderPageResult> {
  let fellBackToLive = false
  try {
    const outcome = await readStructuredAgentSessionOlderPage({
      target: args.target,
      sessionId: args.sessionId,
      getState: () => args.getLocalState() ?? args.owner.getSnapshot().state,
      apply: (action: StructuredAgentSessionAction) => {
        const next =
          action.type === 'history-window' && action.page.hasNewer
            ? reduceStructuredAgentSession(args.owner.getSnapshot().state, action)
            : null
        fellBackToLive ||= next === null
        args.setLocalWindow(next)
      },
      shouldStop: () => !args.isCurrent() || args.find.signal.aborted,
      find: args.find
    })
    return fellBackToLive &&
      !args.owner.getSnapshot().state.items.some((i) => i.itemId === args.find.entryId)
      ? await args.owner.loadOlder(args.find)
      : outcome
  } finally {
    if (args.isCurrent()) {
      args.onDone()
    }
  }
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
  const [scoped, setScoped] = useState<ScopedWindow | null>(null)
  const [loadingScope, setLoadingScope] = useState<{
    owner: StructuredAgentSessionReadOwner
    sessionId: string
    epoch: string | null
  } | null>(null)
  const [localGeneration, setLocalGeneration] = useState(0)
  const activeWindow =
    scoped !== null &&
    scoped.owner === owner &&
    scoped.sessionId === sessionId &&
    scoped.epoch === ownerState.epoch &&
    scoped.state.hasNewer
      ? scoped.state
      : null
  const localLoadingOlder =
    loadingScope !== null &&
    loadingScope.owner === owner &&
    loadingScope.sessionId === sessionId &&
    loadingScope.epoch === ownerState.epoch

  const activeWindowRef = useRef(activeWindow)
  const requestIdRef = useRef(0)
  const inFlightOlderRef = useRef<Promise<NativeChatOlderPageResult> | null>(null)

  useLayoutEffect(() => {
    activeWindowRef.current = activeWindow
  }, [activeWindow])

  useEffect(
    () => () => {
      requestIdRef.current += 1
      inFlightOlderRef.current = null
    },
    [owner, sessionId, target, ownerState.epoch]
  )

  const clearLocal = useCallback((bump: boolean) => {
    requestIdRef.current += 1
    inFlightOlderRef.current = null
    activeWindowRef.current = null
    setScoped(null)
    setLoadingScope(null)
    if (bump) {
      setLocalGeneration((v) => v + 1)
    }
  }, [])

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
        const epoch = live.epoch
        if (!epoch || (!live.hasOlder && !live.hasNewer && !activeWindowRef.current)) {
          return 'exhausted'
        }
        const requestId = ++requestIdRef.current
        inFlightOlderRef.current = null
        setLoadingScope({ owner, sessionId, epoch })
        return runPaneFindWindowRead({
          target,
          sessionId,
          owner,
          find,
          requestId,
          isCurrent: () => requestIdRef.current === requestId,
          getLocalState: () => activeWindowRef.current,
          setLocalWindow: (next) => {
            activeWindowRef.current = next
            setScoped(next ? { owner, sessionId, epoch, state: next } : null)
            setLocalGeneration((v) => v + 1)
          },
          onDone: () => setLoadingScope(null)
        })
      }
      const cur = activeWindowRef.current
      if (!cur || !cur.hasNewer || live.epoch !== cur.epoch) {
        return owner.loadOlder(find)
      }
      if (inFlightOlderRef.current) {
        return inFlightOlderRef.current
      }
      const epoch = cur.epoch
      const requestId = ++requestIdRef.current
      setLoadingScope({ owner, sessionId, epoch })
      const promise = readStructuredAgentSessionOlderPage({
        target,
        sessionId,
        getState: () => activeWindowRef.current ?? owner.getSnapshot().state,
        apply: (action) => {
          const prev = activeWindowRef.current
          if (!prev?.hasNewer || !epoch) {
            return
          }
          const next = reduceStructuredAgentSession(prev, action)
          activeWindowRef.current = next
          setScoped({ owner, sessionId, epoch, state: next })
        },
        shouldStop: () => requestIdRef.current !== requestId
      }).finally(() => {
        if (requestIdRef.current === requestId) {
          inFlightOlderRef.current = null
          setLoadingScope(null)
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
