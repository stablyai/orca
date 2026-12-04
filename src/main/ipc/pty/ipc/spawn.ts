import { formatTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { getPtyIpc } from '../pty-host-bindings'
import { runPtyIpcSpawn } from './spawn-run'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { attachOnlyViewOf, attachViewAfterHiddenStart } from '../pane/attach-only-view'
import { attachPaneView } from './attach-pane'
import { isActiveManagedAuthBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { isCodexRestartPtyProvenWsl } from '../host-env/codex-restart-runtime'

export function installPtySpawnIpcHandler(deps: PtySpawnIpcDeps): void {
  const ipcMain = getPtyIpc()
  const { getLocalPtyStartupPromise } = deps

  ipcMain.handle('pty:spawn', async (_event, args: PtySpawnIpcArgs) => {
    if (isActiveManagedAuthBlocked()) {
      throw new Error('Sign in is required by your organization before starting terminals.')
    }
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
      return await runPtyIpcSpawn(deps, args)
    } catch (error) {
      const message = formatTerminalStartFailure(error)
      if (message) {
        throw new Error(message)
      }
      throw error
    }
  })
  ipcMain.handle('pty:attachPane', (_event, request: unknown) => attachPaneView(deps, request))
  ipcMain.handle('pty:isCodexRestartPtyProvenWsl', async (_event, ptyId: unknown) => {
    if (process.platform !== 'win32' || typeof ptyId !== 'string' || !ptyId) {
      return false
    }
    await getLocalPtyStartupPromise()
    return isCodexRestartPtyProvenWsl(ptyId)
  })
}
