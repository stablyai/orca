import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { GetSelectedCodexHomePath, PrepareClaudeAuth } from './host-env/types'
import { installPtyInspectIpcHandlers } from './ipc/inspect'
import { clearPtyIpcChannels } from './ipc/clear-pty-ipc-channels'
import type { ensureLinuxTerminalOrcaCliShimDir } from '../../cli/launchers/linux-terminal-orca-cli-shim'
import { getPtyIpc } from './pty-host-bindings'
import type { PtyIpcSession, PtyIpcSessionOptions } from './session'
import type { PtyRuntimeControllerDeps } from './runtime/controller-deps'
import type { PtySessionController } from './runtime/controller'
import { installTerminalViewAttributesIpc } from './ipc/terminal-view-attributes-ipc'
import { createLocalPtyStartupPromises } from './provider/local-startup-promises'
import { installPowerSignalBreadcrumbs } from './delivery/debug'

export type InstallPtyIpcArgs = {
  runtime?: OrcaRuntimeService
  getSelectedCodexHomePath?: GetSelectedCodexHomePath
  getSettings?: () => GlobalSettings
  prepareClaudeAuth?: PrepareClaudeAuth
  store?: Store
  options?: PtyIpcSessionOptions
}

export type DesktopPtyBootstrap = {
  windowState: Pick<PtyIpcSession, 'ptyWindowHolders' | 'retiredRejectedPtyIds' | 'inputQueue'>
  publish(deps: PtyRuntimeControllerDeps, controller: PtySessionController): void
}

export type InstallTerminalCliShim = typeof ensureLinuxTerminalOrcaCliShimDir

export function installPtyBootstrap(
  args: InstallPtyIpcArgs,
  installCliShim: InstallTerminalCliShim,
  pendingDispatch?: () => Promise<unknown> | undefined
) {
  if (process.platform === 'linux') {
    const appEnvironment = getAppEnvironment()
    if (appEnvironment.isPackaged()) {
      installCliShim({ userDataPath: appEnvironment.getPath('userData') })
    }
  }
  const ipcMain = getPtyIpc()
  const startupPromises = createLocalPtyStartupPromises(args.options)

  clearPtyIpcChannels(ipcMain)
  installTerminalViewAttributesIpc(args)
  installPowerSignalBreadcrumbs()
  installPtyInspectIpcHandlers({
    pendingDispatch,
    getLocalPtyProviderStartupPromise: startupPromises.getLocalPtyProviderStartupPromise,
    ptyRecordOf: (ptyId) => args.runtime?.ptyRecordOf(ptyId)
  })
  return startupPromises
}

export function updatePtyWindowOptions(
  target: Pick<InstallPtyIpcArgs, 'options'>,
  args: InstallPtyIpcArgs
): void {
  if (args.options) {
    target.options = {
      ...target.options,
      ...(args.options.isRecoveryReloadInFlight
        ? { isRecoveryReloadInFlight: args.options.isRecoveryReloadInFlight }
        : {}),
      ...(args.options.systemPrefersDark
        ? { systemPrefersDark: args.options.systemPrefersDark }
        : {})
    }
  }
}
