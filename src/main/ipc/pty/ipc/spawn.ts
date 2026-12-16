import { formatTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { getPtyIpc } from '../pty-host-bindings'
import { resolvePersistedStablePaneOwner } from '../pane/stable-owner'
import { resolveEarlyPaneKey } from './spawn-begin'
import { runPtyIpcSpawn } from './spawn-run'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { attachOnlyViewOf, attachViewAfterHiddenStart } from '../pane/attach-only-view'
import { attachPaneView } from './attach-pane'
import { isActiveManagedAuthBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { isDeferredDaemonInitPending } from '../../../daemon/providers/lifecycle/daemon-provider-state'
import { isHostStoppingOrShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { LocalPtyHostShuttingDownError } from '../provider/local-startup-promises'

function hasSavedOwner(deps: PtySpawnIpcDeps, args: PtySpawnIpcArgs): boolean {
  const key = resolveEarlyPaneKey(args)
  return Boolean(
    key &&
    args.worktreeId &&
    resolvePersistedStablePaneOwner(deps.store, key, args.worktreeId, args.connectionId)
  )
}

export function installPtySpawnIpcHandler(deps: PtySpawnIpcDeps): void {
  const ipcMain = getPtyIpc()
  const { getLocalPtyStartupPromise } = deps

  ipcMain.handle('pty:spawn', async (_event, args: PtySpawnIpcArgs) => {
    if (isActiveManagedAuthBlocked()) {
      throw new Error('Sign in is required by your organization before starting terminals.')
    }
    const execute = async (): Promise<Awaited<ReturnType<typeof runPtyIpcSpawn>>> => {
      const hostId = getConnectionExecutionHostId(args.connectionId)
      if (hostId === LOCAL_EXECUTION_HOST_ID && isHostStoppingOrShuttingDown()) {
        throw new LocalPtyHostShuttingDownError()
      }
      const overlapDeferredInit =
        hostId === LOCAL_EXECUTION_HOST_ID &&
        isDeferredDaemonInitPending() &&
        args.replacesPtyId === undefined &&
        !args.sessionId &&
        !attachOnlyViewOf(args) &&
        !hasSavedOwner(deps, args)
      const startupPromise = getLocalPtyStartupPromise(hostId)
      if (startupPromise) {
        if (overlapDeferredInit) {
          // Overlap cold daemon startup with independent pane/agent launch preflight before provider lookup.
          startupPromise.catch(() => {})
          return await runPtyIpcSpawn(deps, args, startupPromise)
        }
        await startupPromise
      }
      if (attachOnlyViewOf(args) && args.sessionId && args.initiallyHidden !== true) {
        return await attachViewAfterHiddenStart(
          args.sessionId,
          deps.transitionSpawnHiddenRendererPtyDeliveryState,
          () => runPtyIpcSpawn(deps, args)
        )
      }
      return await runPtyIpcSpawn(deps, args)
    }
    try {
      return await execute()
    } catch (error) {
      const message = formatTerminalStartFailure(error)
      if (message) {
        throw new Error(message)
      }
      throw error
    }
  })
  ipcMain.handle('pty:attachPane', (event, request: unknown) =>
    attachPaneView(deps, request, event)
  )
}
