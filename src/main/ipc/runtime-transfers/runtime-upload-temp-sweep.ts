import { setTimeout } from 'node:timers/promises'
import type { RuntimeUploadFileStreamRequest } from '../../../shared/file-import/runtime-upload-staging-contract'
import { callRuntimeUploadFileMutation } from './runtime-upload-file-mutation'

const RUNTIME_UPLOAD_SWEEP_ATTEMPTS = 2
const RUNTIME_UPLOAD_SWEEP_SETTLE_MS = 250

/** Sweep twice: one in-flight append can recreate a deleted temp file; sequential slices bound this to one late write. */
export async function sweepAbandonedRuntimeUploadTempPath(
  userDataPath: string,
  args: RuntimeUploadFileStreamRequest
): Promise<void> {
  for (let attempt = 0; attempt < RUNTIME_UPLOAD_SWEEP_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await setTimeout(RUNTIME_UPLOAD_SWEEP_SETTLE_MS)
    }
    try {
      await callRuntimeUploadFileMutation(userDataPath, {
        selector: args.environmentId,
        method: 'files.delete',
        params: {
          worktree: args.worktree,
          relativePath: args.relativePath,
          recursive: false,
          expectedSshTargetId: args.expectedSshTargetId,
          expectedSshConnectionGeneration: args.expectedSshConnectionGeneration,
          expectedExecutionHostId: args.expectedExecutionHostId
        },
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: args.expectedEnvironmentPairingRevision,
        expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId,
        // Nobody asked for this cleanup: it must never wake a host Orca stopped idle.
        background: true
      })
    } catch {
      // Nothing to escalate; the next pass (if any) still runs.
    }
  }
}
