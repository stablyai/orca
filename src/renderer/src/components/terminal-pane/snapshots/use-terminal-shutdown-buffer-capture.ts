import { useEffect } from 'react'
import { useAppStore } from '../../../store'
import {
  shutdownBufferCaptures,
  type ShutdownBufferCaptureOptions
} from '@/store/terminals/sleep/shutdown-buffer-captures'
import {
  ordinaryParkCaptures,
  type OrdinaryParkCapture
} from '../parking/capture/ordinary-park-capture-episodes'
import {
  captureTerminalShutdownLayout,
  serializePanesInSeparateTasks,
  type SerializedPaneScrollback
} from './terminal-shutdown-layout-capture'
import { resolveLeafScrollbackBuffers } from './leaf-scrollback-resolution'
import { shouldPreserveTerminalScrollbackBuffers } from '../../../../../shared/workspace-session/workspace-session-terminal-buffers'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useTerminalShutdownBufferCapture({
  tabSurface,
  paneHost,
  layoutWrites,
  storeActions
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'layoutWrites' | 'storeActions'>): void {
  const { tabId, worktreeId } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { clearedScrollbackLeafIdsRef } = layoutWrites
  const { setTabLayout, setTabLocalOnlyScrollback } = storeActions
  useEffect(() => {
    let sharedCaptureCount = 0
    const captureBuffers = (
      options?: ShutdownBufferCaptureOptions,
      parkedScrollback?: SerializedPaneScrollback
    ): void => {
      const manager = managerRef.current
      const state = useAppStore.getState()
      const existing = state.terminalLayoutsByTabId[tabId]
      // Mounting stores the layout; only closing the tab or its workspace removes it.
      if (!manager || !existing) {
        return
      }
      const panes = manager.getPanes()
      if (panes.length === 0) {
        return
      }
      const includeLocalBuffers = options?.includeLocalBuffers ?? true
      const shouldCaptureScrollbackBuffers = includeLocalBuffers
        ? true
        : shouldPreserveTerminalScrollbackBuffers(worktreeId, state.repos)
      const layout = captureTerminalShutdownLayout({
        manager,
        paneTransports: paneTransportsRef.current,
        existingLayout: existing,
        // Empty mid-replay captures must fall back to the last good shared or local buffer.
        priorBuffersByLeafId: resolveLeafScrollbackBuffers({
          shared: existing,
          localOnly: state.localOnlyScrollbackByTabId[tabId]
        }),
        captureBuffers: shouldCaptureScrollbackBuffers,
        serializedScrollback: parkedScrollback,
        clearedScrollbackLeafIds: clearedScrollbackLeafIdsRef.current
      })
      if (!parkedScrollback) {
        sharedCaptureCount += 1
      }
      if (parkedScrollback && layout.buffersByLeafId) {
        // Cold parks are frequent: keep layout structure shared but buffer bytes in the local-only field excluded from remote export.
        const { buffersByLeafId, ...structureOnly } = layout
        setTabLayout(tabId, structureOnly)
        setTabLocalOnlyScrollback(tabId, buffersByLeafId)
      } else {
        setTabLayout(tabId, layout)
        // A shared capture supersedes whatever the last park left behind, so the local copy goes.
        setTabLocalOnlyScrollback(tabId, null)
      }
      for (const pane of panes) {
        clearedScrollbackLeafIdsRef.current.delete(pane.leafId)
      }
    }
    const captureForPark: OrdinaryParkCapture = async (signal) => {
      const sharedCaptureCountAtStart = sharedCaptureCount
      const scrollback = await serializePanesInSeparateTasks(
        managerRef.current?.getPanes() ?? [],
        signal
      )
      return () => {
        // A sleep or shutdown capture taken meanwhile is newer, and must stay shared.
        if (sharedCaptureCount === sharedCaptureCountAtStart) {
          captureBuffers({ includeLocalBuffers: false }, scrollback)
        }
      }
    }
    shutdownBufferCaptures.set(tabId, captureBuffers)
    ordinaryParkCaptures.set(tabId, captureForPark)
    return () => {
      if (ordinaryParkCaptures.get(tabId) === captureForPark) {
        ordinaryParkCaptures.delete(tabId)
      }
      if (shutdownBufferCaptures.get(tabId) === captureBuffers) {
        shutdownBufferCaptures.delete(tabId)
      }
    }
  }, [
    tabId,
    worktreeId,
    setTabLayout,
    setTabLocalOnlyScrollback,
    clearedScrollbackLeafIdsRef,
    managerRef,
    paneTransportsRef
  ])
}
