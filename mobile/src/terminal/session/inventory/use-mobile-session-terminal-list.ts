import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useRef, useCallback, useEffect, useMemo } from 'react'
import { sessionTerminalListRead } from '../mobile-session-terminal-operations'
import type { TerminalRecord as Terminal } from './mobile-terminal-records'
import {
  getTerminalRecordsFromSessionTabs,
  mergeTerminalListWithKnownRecords,
  terminalRecordsEqual
} from './mobile-terminal-records'
import { unlistedCreatedTab } from '../../../session/tabs/unlisted-created-tab'
import {
  createTerminalPrunePredicate,
  pruneTerminalHandleMap
} from './mobile-terminal-prune-decision'
import { MobileTerminalInventoryRequest } from './mobile-terminal-inventory-request'
import type { MobileTerminalInventoryRefreshOptions } from './use-mobile-terminal-inventory-recovery'
import { recomputeOn } from '../../../hooks/recompute-on'

export function useMobileSessionTerminalList(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'terminalState'
    | 'streams'
    | 'selection'
    | 'nativeChat'
    | 'subscriptions'
    | 'streamDisplay'
  >
) {
  const { hostId, worktreeId } = scope.route
  const { client } = scope.connection
  const { setTerminals, terminalsRef, setTerminalKeyboardMetrics, setTerminalModes } =
    scope.terminalState
  const { sessionTabsRef } = scope.tabState
  const {
    ptyModesRef,
    terminalCwdRef,
    subscribeSeqRef,
    initialModesSeenRef,
    webReadyHandlesRef,
    terminalRefs,
    terminalUnsubsRef,
    viewportResubscribeBudgetRef
  } = scope.streams
  const { terminalResume, unsubscribeTerminal } = scope.subscriptions
  const { activeHandleRef, pendingSelectionRef } = scope.selection
  const { showNativeChatRef } = scope.nativeChat
  const { nativeChatStream } = scope.streamDisplay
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

            const created = unlistedCreatedTab(pendingSelectionRef.current)
            const terminals = created
              ? [...result.terminals, ...getTerminalRecordsFromSessionTabs([created])]
              : result.terminals
            const liveHandles = new Set(terminals.map((terminal) => terminal.handle))
            const pruneContext = {
              liveHandles,
              showNativeChat: showNativeChatRef.current,
              activeHandle: activeHandleRef.current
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
                terminalResume.documentEmptied(handle)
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
            const deduped = terminals.filter((t) => {
              if (seen.has(t.handle)) {
                return false
              }
              seen.add(t.handle)
              return true
            })

            const mergedTerminals = mergeTerminalListWithKnownRecords(
              deduped,
              terminalsRef.current,
              sessionTabsRef.current
            )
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
