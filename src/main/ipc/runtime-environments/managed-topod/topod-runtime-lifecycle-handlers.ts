import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { TopodManagedRuntimeStatus } from '../../../../shared/remote-runtime/topod-lifecycle/topod-managed-runtime'
import { createManagedTopodEnvironment } from '../../../managed-server/lifecycle/topod-runtime-deployment'
import { getManagedTopodRuntimeStatus } from '../../../managed-server/lifecycle/topod-runtime-status'

export function registerTopodRuntimeLifecycleHandlers(
  options: {
    getUserDataPath: () => string
  },
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:deployTopod',
    async (_event, args: { name: string; sshTargetId: string; force?: boolean }) =>
      createManagedTopodEnvironment(options.getUserDataPath(), {
        name: requiredString(args?.name, 'Server name'),
        sshTargetId: requiredString(args?.sshTargetId, 'SSH target'),
        force: args?.force === true
      })
  )
  ipc.handle(
    'runtimeEnvironments:getTopodStatus',
    (
      _event,
      args: { selector: string; terminalCensus?: false }
    ): Promise<TopodManagedRuntimeStatus> =>
      getManagedTopodRuntimeStatus(
        options.getUserDataPath(),
        requiredString(args?.selector, 'Server'),
        undefined,
        args?.terminalCensus === false ? { terminalCensus: false } : {}
      )
  )
}

export function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required.`)
  }
  return value.trim()
}
