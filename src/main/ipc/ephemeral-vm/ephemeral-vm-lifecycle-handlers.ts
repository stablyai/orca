import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { IpcHandleRegistrar } from '../lazy-ipc-group'

export function registerEphemeralVmLifecycleHandlers(
  runtime: OrcaRuntimeService,
  ipc: IpcHandleRegistrar
): void {
  // The window's wake shares the runtime's single VM wake path with its sleep's suspend.
  ipc.handle('ephemeralVm:resumeWorkspace', async (_event, args: { workspaceId: string }) => {
    const { toWorkspaceLifecycleResult } =
      await import('../../ephemeral-vm/workspace-lifecycle-result')
    return toWorkspaceLifecycleResult(() =>
      runtime.parts.workspaces.wakeWorkspaceVm(args.workspaceId)
    )
  })
  // Suspend VM with nothing open; a workspace with open panels sleeps, which suspends it after.
  ipc.handle('ephemeralVm:suspendWorkspace', async (_event, args: { workspaceId: string }) => {
    const { toWorkspaceLifecycleResult } =
      await import('../../ephemeral-vm/workspace-lifecycle-result')
    return toWorkspaceLifecycleResult(async () => {
      await runtime.parts.workspaces.suspendWorkspaceVm(args.workspaceId)
      return null
    })
  })
}
