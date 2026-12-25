import { listEphemeralVmRuntimesCachedAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { writeEphemeralVmRuntimeStatus } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { ephemeralVmFailure } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'

export async function removeEphemeralVmRuntimeSshTarget(args: {
  userDataPath: string
  runtime: EphemeralVmRuntimeRecord
  removeTarget: (targetId: string) => Promise<void>
}): Promise<EphemeralVmRuntimeRecord> {
  const current = await getCurrentRuntime(args.userDataPath, args.runtime)
  if (!current.sshTargetId) {
    return finishCompletedCleanup(args.userDataPath, current)
  }
  try {
    await args.removeTarget(current.sshTargetId)
  } catch {
    const latest = await getCurrentRuntime(args.userDataPath, current)
    if (!latest.sshTargetId) {
      return finishCompletedCleanup(args.userDataPath, latest)
    }
    return writeEphemeralVmRuntimeStatus(args.userDataPath, latest.id, {
      status: 'cleanup_failed',
      cleanupLastError: ephemeralVmFailure('sshTargetRemoveFailed')
    })
  }
  const latest = await getCurrentRuntime(args.userDataPath, current)
  const status = latest.cleanupStatus === 'succeeded' ? 'cleaned' : latest.status
  return writeEphemeralVmRuntimeStatus(args.userDataPath, latest.id, {
    status,
    ...(status === 'cleaned' ? { cleanupLastError: null } : {}),
    connectionMode: null,
    sshTargetId: null
  })
}

async function getCurrentRuntime(
  userDataPath: string,
  fallback: EphemeralVmRuntimeRecord
): Promise<EphemeralVmRuntimeRecord> {
  return (
    (await listEphemeralVmRuntimesCachedAsync(userDataPath)).find(
      (entry) => entry.id === fallback.id
    ) ?? fallback
  )
}

async function finishCompletedCleanup(
  userDataPath: string,
  runtime: EphemeralVmRuntimeRecord
): Promise<EphemeralVmRuntimeRecord> {
  if (runtime.cleanupStatus !== 'succeeded' || runtime.status === 'cleaned') {
    return runtime
  }
  return writeEphemeralVmRuntimeStatus(userDataPath, runtime.id, {
    status: 'cleaned',
    cleanupLastError: null,
    connectionMode: null,
    sshTargetId: null
  })
}
