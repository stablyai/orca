// Layout-owner build: a main-owned pane's view attaches to the terminal main started; it never starts one.
import { formatTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { PANE_NOT_LIVE_ERROR } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import {
  parsePaneAttachRequest,
  type PaneAttachReply
} from '../../../../shared/terminal/pty/lifecycle/pane-attach-reply'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { attachViewAfterHiddenStart } from '../pane/attach-only-view'
import { runPtyIpcSpawn } from './spawn-run'
import type { PtySpawnIpcDeps } from './spawn-types'

export async function attachPaneView(
  deps: PtySpawnIpcDeps,
  raw: unknown
): Promise<PaneAttachReply<PtySpawnResult>> {
  const request = parsePaneAttachRequest(raw)
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !request || !deps.runtime) {
    throw new Error('pane_attach_request_invalid')
  }
  await deps.getLocalPtyStartupPromise(getConnectionExecutionHostId(null))
  const { worktreeId, tabId, leafId, cols, rows, initiallyHidden } = request
  // Waits for any start of the pane in main, so the attach is ordered after it, never a frame.
  const found = await deps.runtime.settledPaneForAttach({ worktreeId, tabId, leafId })
  if (found.ptyId === null) {
    return { state: 'unknown' }
  }
  if (found.ptyId) {
    const sessionId = found.ptyId
    const attach = (): Promise<PtySpawnResult> =>
      runPtyIpcSpawn(deps, {
        cols,
        rows,
        worktreeId,
        tabId,
        leafId,
        sessionId,
        attachOnlyView: true,
        ...(initiallyHidden ? { initiallyHidden } : {})
      })
    try {
      const terminal = initiallyHidden
        ? await attach()
        : await attachViewAfterHiddenStart(
            sessionId,
            deps.transitionSpawnHiddenRendererPtyDeliveryState,
            attach
          )
      return { state: 'attached', terminal, ...(found.launch ? { launch: found.launch } : {}) }
    } catch (error) {
      if (!(error instanceof Error && error.message === PANE_NOT_LIVE_ERROR)) {
        const message = formatTerminalStartFailure(error)
        throw message ? new Error(message) : error
      }
    }
  }
  const start = found.start
  if (
    start &&
    (start.status === 'sleeping' || start.status === 'held' || start.status === 'failed')
  ) {
    return { state: start.status, ...(start.reason ? { reason: start.reason } : {}) }
  }
  return found.consumed || found.ptyId ? { state: 'exited' } : { state: 'unstarted' }
}
