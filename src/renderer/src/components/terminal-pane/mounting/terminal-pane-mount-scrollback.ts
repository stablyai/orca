import { useAppStore } from '@/store/index'
import { hasPendingPaneStart } from '../layout/ownership/terminal-layout-active-leaf'
import { normalizeTerminalLayoutSnapshot } from '../layout/terminal-layout-normalization'
import {
  hydrateTerminalScrollbackRefs,
  restoreRetainedInlineScrollback
} from '../snapshots/terminal-scrollback-ref-hydration'
import type { LocalScrollbackSnapshots } from '@/runtime/hosted-terminals/hydration/host-terminal-scrollback-hydration'
import type { UseTerminalPaneLifecycleDeps } from './terminal-pane-lifecycle-types'

export function prepareTerminalPaneScrollback(
  deps: UseTerminalPaneLifecycleDeps,
  snapshots: LocalScrollbackSnapshots,
  retainedInlineLayout: UseTerminalPaneLifecycleDeps['initialLayoutRef']['current'] | undefined
): boolean {
  const paneStarts = useAppStore.getState().terminalPaneStartsByPaneKey
  const normalizedInitialLayout = normalizeTerminalLayoutSnapshot(deps.initialLayoutRef.current, {
    isLeafPending: (leafId) => hasPendingPaneStart(paneStarts, deps.tabId, leafId)
  })
  if (normalizedInitialLayout.changed) {
    deps.initialLayoutRef.current = normalizedInitialLayout.snapshot
    useAppStore.getState().setTabLayout(deps.tabId, normalizedInitialLayout.snapshot)
  }
  const initialLayoutHadBuffers = Boolean(deps.initialLayoutRef.current.buffersByLeafId)
  deps.initialLayoutRef.current = restoreRetainedInlineScrollback(
    deps.initialLayoutRef.current,
    retainedInlineLayout,
    useAppStore.getState().localOnlyScrollbackByTabId[deps.tabId],
    deps.clearedScrollbackLeafIdsRef?.current
  )
  const hydratedInitialScrollback = hydrateTerminalScrollbackRefs(
    deps.initialLayoutRef.current,
    snapshots
  )
  if (hydratedInitialScrollback.hydrated) {
    deps.initialLayoutRef.current = hydratedInitialScrollback.layout
  }
  return initialLayoutHadBuffers
}
