import { useCallback, useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { SUMMARY_STATE_ORDER } from '@/lib/agent-status/presentation/agent-summary-state-order'
import { agentRowDisplayDotState } from '#shared/agent-row-dot-state'
import type { AgentListStatus } from '#shared/agent-status/presentation/agent-list-status'
import type { DesktopTree } from './desktop-tree'
import { branchKeys } from './desktop-move'

export function useDesktopBranchSignal(tree: DesktopTree | undefined, paneKey: string) {
  const projection = useAppStoreKey('agentStatusByPaneKey', (status) => status.projection)
  const descendants = useMemo(
    () => (tree?.children.has(paneKey) ? branchKeys(tree, paneKey).slice(1) : []),
    [tree, paneKey]
  )
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = descendants.flatMap((key) => [
        projection.subscribe(`row\0${key}`, listener),
        projection.subscribe(`children\0${key}`, listener)
      ])
      return () => {
        for (const stop of stops) {
          stop()
        }
      }
    },
    [descendants, projection]
  )
  const snapshot = useCallback(() => {
    if (!descendants.length) {
      return undefined
    }
    const states = new Set<AgentListStatus>()
    for (const key of [paneKey, ...descendants]) {
      const nativeSignal = projection.display.children(key).signal
      if (nativeSignal) {
        states.add(nativeSignal)
      }
      const row = key === paneKey ? undefined : projection.row(key)
      if (row) {
        states.add(agentRowDisplayDotState(row))
      }
    }
    return SUMMARY_STATE_ORDER.find(
      (state) =>
        state !== 'done' && state !== 'idle' && state !== 'unverifiable' && states.has(state)
    )
  }, [descendants, paneKey, projection])

  return useAppViewExternalStore(subscribe, snapshot, snapshot)
}
