import { ORCA_UNINSTALL_IPC_CHANNELS } from '#shared/uninstall/orca-uninstall-types'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import type { UninstallDesktop } from '../ipc/orca-uninstall'
import type { Store } from '../persistence/loading-store/store'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'

type Action = Extract<BackendRuntimeCoreIpcHostParams, { op: 'uninstall' }>['action']

export function registerBackendUninstall({
  registrar,
  store,
  userDataPath,
  callHost
}: {
  registrar: IpcHandleRegistrar
  store: Store
  userDataPath: string
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}): void {
  registerLazyBackendIpcGroup(registrar, ORCA_UNINSTALL_IPC_CHANNELS, async (ipc) => {
    const { registerOrcaUninstallHandlers } = await import('../ipc/orca-uninstall')
    const call = <A extends Action>(action: A) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main invokes the corresponding UninstallDesktop method for each action.
      callHost({ op: 'uninstall', action }) as Promise<
        Awaited<ReturnType<UninstallDesktop[A['kind']]>>
      >
    registerOrcaUninstallHandlers(
      store,
      ipc,
      userDataPath,
      {
        identity: () => call({ kind: 'identity' }),
        getCliStatus: () => call({ kind: 'getCliStatus' }),
        removeCli: () => call({ kind: 'removeCli' }),
        reveal: (path) => call({ kind: 'reveal', path }),
        openWindowsUninstaller: (path) => call({ kind: 'openWindowsUninstaller', path }),
        quit: () => call({ kind: 'quit' })
      },
      (event) => event.sender
    )
  })
}
