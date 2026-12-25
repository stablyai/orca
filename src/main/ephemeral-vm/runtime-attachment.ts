import { mutateEphemeralVmRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

export async function attachEphemeralVmRuntimeToWorkspace(args: {
  userDataPath: string
  runtimeId: string
  workspaceId: string
}): Promise<EphemeralVmRuntimeRecord> {
  const runtime = await mutateEphemeralVmRuntime(args.userDataPath, {
    kind: 'attach',
    runtimeId: args.runtimeId,
    workspaceId: args.workspaceId
  })
  if (!runtime) {
    throw new Error(`Unknown ephemeral VM runtime: ${args.runtimeId}`)
  }
  return runtime
}
