import {
  compareDiskWritePrecondition,
  diskConflictFromReadFailure,
  FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY,
  FILE_WRITE_IF_UNCHANGED_METHOD,
  hostEnforcesPrecondition,
  FILE_WRITE_OK,
  FILE_WRITE_UNCHANGED,
  parseFileWriteResult,
  type FileWriteDiskComparison,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../../../shared/file-write/file-write-disk-precondition'
import {
  getDiskBaselineSignature,
  getWrittenContentDiskSignature
} from '../../../../../shared/file-write/disk-baseline-signature'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import {
  callRuntimeFileMutationWithCapabilities,
  isRuntimeConnectionChangedError
} from './runtime-file-mutation-rpc'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { captureRuntimeTargetPairing } from '../../rpc/environment-revisions/runtime-target-pairing'
import type {
  RuntimeFileOperationArgs,
  RuntimeReadableFileContent
} from '../runtime-file-client-types'

type ReadDisk = () => Promise<RuntimeReadableFileContent>

/** `files.write` params; the guarded method adds `diskPrecondition`. */
export type RemoteFileWriteParams = {
  worktree: string
  relativePath: string
  content: string
  expectedExecutionHostId: 'local' | `ssh:${string}`
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
}

type RemoteFileContext = RuntimeFileOperationArgs & {
  target: RuntimeClientTarget & { kind: 'environment' }
}

async function diskHoldsWrittenContent(readDisk: ReadDisk, content: string): Promise<boolean> {
  try {
    const current = await readDisk()
    return (
      !current.isBinary &&
      getDiskBaselineSignature(current.content) === getWrittenContentDiskSignature(content)
    )
  } catch {
    return false
  }
}

/**
 * A guarded remote save. The host compares at write time when it serves `files.writeIfUnchanged`;
 * an older host gets a client-side compare before a plain write.
 */
export async function writeRemoteFileIfUnchanged(
  context: RemoteFileContext,
  filePath: string,
  content: string,
  params: RemoteFileWriteParams,
  precondition: FileWriteDiskPrecondition,
  beforeSend?: () => void
): Promise<FileWriteResult> {
  // Why once per save: a retry may follow a reconnect, never a re-pair to another host.
  const pairing = captureRuntimeTargetPairing(
    context.target,
    context.expectedEnvironmentPairingRevision,
    beforeSend
  )
  pairing.assertCurrent()
  const readDisk: ReadDisk = async () => {
    const { readWorktreeFileContent } = await loadChunkWithRetry(
      () => import('../reads/runtime-file-read-client'),
      { reloadKey: 'remote-save-disk-read', canRecover: () => false }
    ).catch((cause: unknown) => {
      // A missing module must never satisfy a missing-file precondition.
      throw new Error('Could not load the disk reader for this save.', { cause })
    })
    pairing.assertCurrent()
    const current = await readWorktreeFileContent({ ...context, target: pairing.target }, filePath)
    pairing.assertCurrent()
    return current
  }
  const attempt = async (): Promise<FileWriteResult> =>
    parseFileWriteResult(
      await callRuntimeFileMutationWithCapabilities<unknown>(
        pairing.target,
        'files.write',
        async (capabilities) => {
          if (hostEnforcesPrecondition(capabilities, precondition)) {
            return {
              method: FILE_WRITE_IF_UNCHANGED_METHOD,
              params: { ...params, diskPrecondition: precondition }
            }
          }
          const diskConflict = await checkDiskPreconditionFromClient(
            readDisk,
            precondition,
            content
          )
          pairing.assertCurrent()
          if (diskConflict === 'identical') {
            return { result: FILE_WRITE_UNCHANGED }
          }
          if (diskConflict) {
            return { result: { ok: false, diskConflict } }
          }
          return capabilities.includes(FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY)
            ? {
                method: FILE_WRITE_IF_UNCHANGED_METHOD,
                params: { ...params, diskPrecondition: precondition }
              }
            : { params }
        },
        15_000,
        pairing.revision
      )
    )
  try {
    return await attempt()
  } catch (error) {
    if (!pairing.isCurrent()) {
      throw error
    }
    if (isRuntimeConnectionChangedError(error)) {
      // Why: nothing was sent; one retry re-probes the new connection's capabilities.
      return attempt()
    }
    // Why: a reply lost to the transport may follow a write that landed; keeping it avoids refusing the next save.
    if (
      isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error)) &&
      (await diskHoldsWrittenContent(readDisk, content)) &&
      pairing.isCurrent()
    ) {
      return FILE_WRITE_OK
    }
    throw error
  }
}

/**
 * For a host that would strip the precondition: compare from here before the unguarded write.
 * A read failure that doesn't prove the disk state fails the save rather than writing unverified.
 */
async function checkDiskPreconditionFromClient(
  readDisk: ReadDisk,
  precondition: FileWriteDiskPrecondition,
  content: string
): Promise<FileWriteDiskComparison> {
  let current: { content: string; isBinary: boolean }
  try {
    current = await readDisk()
  } catch (error) {
    return diskConflictFromReadFailure(precondition, error)
  }
  return compareDiskWritePrecondition(
    precondition,
    current.isBinary ? undefined : current.content,
    content
  )
}
