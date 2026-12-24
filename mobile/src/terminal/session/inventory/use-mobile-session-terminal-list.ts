import { useRef, useCallback, useEffect, useMemo } from 'react'
import { sessionTerminalListRead } from '../mobile-session-terminal-operations'
import type { TerminalRecord as Terminal } from './mobile-terminal-records'
import { mergeTerminalListWithKnownRecords, terminalRecordsEqual } from './mobile-terminal-records'
import {
  createTerminalPrunePredicate,
  pruneTerminalHandleMap
} from './mobile-terminal-prune-decision'
import type { MobileSessionTerminalStreamDisplayModel } from '../streaming/use-mobile-session-terminal-stream-display'
import { MobileTerminalInventoryRequest } from './mobile-terminal-inventory-request'
import type { MobileTerminalInventoryRefreshOptions } from './use-mobile-terminal-inventory-recovery'
import { pendingCreatedHandle } from '../../../session/tabs/pending-session-selection'
import { recomputeOn } from '../../../hooks/recompute-on'

type MobileSessionTerminalListScope = Pick<
  MobileSessionTerminalStreamDisplayModel,
  | 'hostId'
  | 'worktreeId'
  | 'client'
  | 'setTerminals'
  | 'terminalsRef'
  | 'sessionTabsRef'
  | 'setTerminalKeyboardMetrics'
  | 'setTerminalModes'
  | 'ptyModesRef'
  | 'terminalCwdRef'
  | 'subscribeSeqRef'
  | 'initialModesSeenRef'
  | 'webReadyHandlesRef'
  | 'terminalResume'
  | 'terminalRefs'
  | 'terminalUnsubsRef'
  | 'viewportResubscribeBudgetRef'
  | 'activeHandleRef'
  | 'pendingSelectionRef'
  | 'showNativeChatRef'
  | 'unsubscribeTerminal'
  | 'nativeChatStream'
>

export function useMobileSessionTerminalList(scope: MobileSessionTerminalListScope) {
  const {
    hostId,
    worktreeId,
    client,
    setTerminals,
    terminalsRef,
    sessionTabsRef,
    setTerminalKeyboardMetrics,
    setTerminalModes,
    ptyModesRef,
    terminalCwdRef,
    subscribeSeqRef,
    initialModesSeenRef,
    webReadyHandlesRef,
    terminalResume,
    terminalRefs,
    terminalUnsubsRef,
    viewportResubscribeBudgetRef,
    activeHandleRef,
    pendingSelectionRef,
    showNativeChatRef,
    unsubscribeTerminal,
    nativeChatStream
  } = scope
  const lastKnownTerminalCountRef = useRef(0)
  const terminalInventoryRequest = useMemo(
    () => recomputeOn([client, hostId, worktreeId], () => new MobileTerminalInventoryRequest()),
    [client, hostId, worktreeId]
  )

  useEffect(() => {
    lastKnownTerminalCountRef.current = 0
    return terminalInventoryRequest.activate()
  }, [terminalInventoryRequest])

  const fetchTerminals = useCallback(
    (opts: MobileTerminalInventoryRefreshOptions = {}): Promise<boolean> => {
      if (!client) {
        return Promise.resolve(false)
      }
      const allowEmptyLoaded = opts.allowEmptyLoaded ?? true
      return terminalInventoryRequest.run(
        allowEmptyLoaded,
        async (allowsEmpty, isCurrent) => {
          try {
            const response = sessionTerminalListRead.interpret(
              await sessionTerminalListRead.request(client, {
                worktree: `id:${worktreeId}`,
                includeVisualLayouts: false,
                includePreview: false
              })
            )
            if (!isCurrent() || !response.accepted) {
              return false
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader checked the array and each row's handle; the rest of a row is the host's terminal record, which this module reads but does not re-declare.
            const result = response.value as { terminals: Terminal[] }
            if (result.terminals.length === 0 && !allowsEmpty()) {
              return true
            }
            // Require consecutive empty inventories so transient omissions cannot flash the screen empty.
            if (result.terminals.length === 0 && lastKnownTerminalCountRef.current > 0) {
              lastKnownTerminalCountRef.current = 0
              return true
            }

            const liveHandles = new Set(result.terminals.map((terminal) => terminal.handle))
            const createdHandle = pendingCreatedHandle(pendingSelectionRef.current)
            const pruneContext = {
              liveHandles,
              showNativeChat: showNativeChatRef.current,
              activeHandle: activeHandleRef.current,
              pendingCreatedHandle: createdHandle
            }
            const shouldPrune = createTerminalPrunePredicate(pruneContext)
            for (const handle of Array.from(terminalUnsubsRef.current.keys())) {
              if (!shouldPrune(handle)) {
                continue
              }
              unsubscribeTerminal(handle)
              terminalRefs.current.delete(handle)
              viewportResubscribeBudgetRef.current.forget(handle)
            }
            for (const handle of webReadyHandlesRef.current) {
              if (shouldPrune(handle)) {
                // Its pane remounts a new, empty document if the handle comes back.
                terminalResume.forget(handle)
              }
            }
            for (const cache of [
              ptyModesRef.current,
              terminalCwdRef.current,
              initialModesSeenRef.current,
              webReadyHandlesRef.current
            ]) {
              for (const handle of cache.keys()) {
                if (shouldPrune(handle)) {
                  cache.delete(handle)
                }
              }
            }
            for (const handle of subscribeSeqRef.current.keys()) {
              if (shouldPrune(handle)) {
                viewportResubscribeBudgetRef.current.forget(handle)
                subscribeSeqRef.current.delete(handle)
              }
            }
            setTerminalModes((prev) => pruneTerminalHandleMap(prev, shouldPrune))
            setTerminalKeyboardMetrics((prev) => pruneTerminalHandleMap(prev, shouldPrune))
            // Reappearing handles may have live PTYs and earn a fresh chat rearm budget.
            nativeChatStream.notifyListedHandles(liveHandles)
            // Refill viewport attempts only after real handle absence and return.
            viewportResubscribeBudgetRef.current.notifyListedHandles(liveHandles)
            lastKnownTerminalCountRef.current = result.terminals.length
            // Dedupe handles from rename/split races before React sees duplicate keys; preserve first-seen strip order.
            const seen = new Set<string>()
            const deduped = result.terminals.filter((t) => {
              if (seen.has(t.handle)) {
                return false
              }
              seen.add(t.handle)
              return true
            })

            const mergedFromList = mergeTerminalListWithKnownRecords(
              deduped,
              terminalsRef.current,
              sessionTabsRef.current
            )
            // Keep a newly created terminal record across lagging terminal.list replies until host publication catches up.
            const pendingCreatedRecord =
              createdHandle && !mergedFromList.some((terminal) => terminal.handle === createdHandle)
                ? terminalsRef.current.find((terminal) => terminal.handle === createdHandle)
                : undefined
            const mergedTerminals = pendingCreatedRecord
              ? [...mergedFromList, pendingCreatedRecord]
              : mergedFromList
            setTerminals((prev) =>
              terminalRecordsEqual(prev, mergedTerminals) ? prev : mergedTerminals
            )
            terminalsRef.current = mergedTerminals

            // Session tabs own surfaces; inventory refreshes only existing terminals’ metadata.
            return true
          } catch {
            // Failed to list terminals
            return false
          }
        },
        opts.onPhysicalRequestStarted
      )
    },
    [
      client,
      worktreeId,
      nativeChatStream,
      terminalInventoryRequest,
      terminalResume,
      unsubscribeTerminal
    ]
  )
  return {
    lastKnownTerminalCountRef,
    fetchTerminals
  }
}

export type MobileSessionTerminalListModel = MobileSessionTerminalStreamDisplayModel &
  ReturnType<typeof useMobileSessionTerminalList>
