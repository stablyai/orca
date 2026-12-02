import { useCallback } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { clearTerminalScrollbackAndFollowOutput } from '@/lib/pane-manager/terminal-scroll/terminal-scrollback-clear'
import { clearWebRuntimeTerminalBuffer } from '@/runtime/hosted-terminals/actions/web-runtime-terminal-buffer-actions'
import type { TerminalPaneStartupController } from '../controller/use-terminal-pane-startup-actions'
import { clearRetainedInlineScrollback } from './terminal-scrollback-ref-hydration'
import { redrawProgramAfterHostClear } from './scrollback-clear-program-redraw'

export function usePaneScrollbackClear({
  initialLayoutRef,
  clearedScrollbackLeafIdsRef,
  paneTransportsRef,
  panePtyBindingsRef,
  persistLayoutSnapshot
}: Pick<
  TerminalPaneStartupController,
  'initialLayoutRef' | 'clearedScrollbackLeafIdsRef' | 'paneTransportsRef' | 'panePtyBindingsRef'
> & {
  persistLayoutSnapshot: () => void
}) {
  const clearPaneScrollback = useCallback(
    (pane: ManagedPane): void => {
      initialLayoutRef.current = clearRetainedInlineScrollback(
        initialLayoutRef.current,
        pane.leafId
      )
      clearedScrollbackLeafIdsRef.current.add(pane.leafId)
      clearTerminalScrollbackAndFollowOutput(pane.terminal)
      const ptyId = paneTransportsRef.current.get(pane.id)?.getPtyId() ?? null
      // Gent: remote hosts run stock Orca, which clears without a repaint; local panes get the daemon's.
      const clearedRemoteHostBuffer = clearWebRuntimeTerminalBuffer(
        ptyId,
        ptyId
          ? redrawProgramAfterHostClear({
              paneId: pane.id,
              ptyId,
              paneTransportsRef,
              panePtyBindingsRef
            })
          : undefined
      )
      if (!clearedRemoteHostBuffer && ptyId) {
        window.api.pty.clearBuffer(ptyId)
      }
      persistLayoutSnapshot()
    },
    [
      initialLayoutRef,
      paneTransportsRef,
      panePtyBindingsRef,
      persistLayoutSnapshot,
      clearedScrollbackLeafIdsRef
    ]
  )
  return { clearPaneScrollback }
}
