import {
  formatTerminalStartFailure,
  TERMINAL_RESUME_MEMORY_REFUSED
} from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { getPtyIpc } from '../pty-host-bindings'
import { runPtyIpcSpawn } from './spawn-run'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { attachOnlyViewOf, attachViewAfterHiddenStart } from '../pane/attach-only-view'
import { attachPaneView } from './attach-pane'
import { isActiveManagedAuthBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { addFanoutListeners } from '../../../runtime/events/event-listener-fanout'
import { OrchestrationError } from '../../../runtime/orchestration/orchestration-error'
import { localWorkerPolicyEnabled } from '../../../runtime/orchestration/local-worker-policy'

export function installPtySpawnIpcHandler(deps: PtySpawnIpcDeps): void {
  const ipcMain = getPtyIpc()
  const { getLocalPtyStartupPromise } = deps

  ipcMain.handle('pty:spawn', async (event, args: PtySpawnIpcArgs) => {
    if (isActiveManagedAuthBlocked()) {
      throw new Error('Sign in is required by your organization before starting terminals.')
    }
    const cancellation =
      localWorkerPolicyEnabled() && !args.connectionId ? new AbortController() : undefined
    const releaseRenderer = cancellation
      ? addFanoutListeners(event.sender, ['destroyed', 'render-process-gone'], () =>
          cancellation.abort(new Error('client_disconnected'))
        )
      : undefined
    try {
      const startupPromise = getLocalPtyStartupPromise(
        getConnectionExecutionHostId(args.connectionId)
      )
      if (startupPromise) {
        await startupPromise
      }
      if (attachOnlyViewOf(args) && args.sessionId && args.initiallyHidden !== true) {
        return await attachViewAfterHiddenStart(
          args.sessionId,
          deps.transitionSpawnHiddenRendererPtyDeliveryState,
          () => runPtyIpcSpawn(deps, args)
        )
      }
      return await runPtyIpcSpawn(deps, args, cancellation?.signal)
    } catch (error) {
      if (error instanceof OrchestrationError && error.code === TERMINAL_RESUME_MEMORY_REFUSED) {
        throw new Error(`${TERMINAL_RESUME_MEMORY_REFUSED}: ${error.message}`)
      }
      const message = formatTerminalStartFailure(error)
      if (message) {
        throw new Error(message)
      }
      throw error
    } finally {
      releaseRenderer?.()
    }
  })
  ipcMain.handle('pty:attachPane', (_event, request: unknown) => attachPaneView(deps, request))
}
