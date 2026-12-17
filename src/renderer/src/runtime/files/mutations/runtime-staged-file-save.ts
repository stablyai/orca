/**
 * A remote text save too large for one request: chunks go to a temp in the host's private staging
 * folder, and the commit writes the target in place under the host's disk precondition, as a
 * one-request save does. Pinned to one runtime connection, because the host ties a save to the
 * socket that began it.
 */
import {
  parseFileWriteResult,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../../../shared/file-write/file-write-disk-precondition'
import {
  STAGED_FILE_SAVE_CHUNK_BYTES,
  STAGED_FILE_SAVE_METHODS,
  STAGED_FILE_SAVE_RUNTIME_CAPABILITY
} from '../../../../../shared/file-write/staged-file-save'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { captureRuntimeTargetPairing } from '../../rpc/environment-revisions/runtime-target-pairing'
import {
  getRuntimeFileMutationStatus,
  RuntimeConnectionChangedError
} from './runtime-file-mutation-rpc'
import { bytesToBase64 } from '../reads/runtime-paged-file-read'

const CHUNK_TIMEOUT_MS = 30_000
const COMMIT_TIMEOUT_MS = 60_000

type StagedSaveTarget = { kind: 'environment'; environmentId: string }

/** `params` is the one-request write's params: worktree, relative path and ownership fields. */
export async function writeRemoteFileStaged(
  target: StagedSaveTarget,
  params: Record<string, unknown>,
  content: string,
  precondition: FileWriteDiskPrecondition | undefined,
  tooLargeForHost: () => Error,
  expectedEnvironmentPairingRevision: number | undefined,
  beforeSend?: () => void
): Promise<FileWriteResult> {
  const pairing = captureRuntimeTargetPairing(target, expectedEnvironmentPairingRevision)
  pairing.assertCurrent()
  const bytes = new TextEncoder().encode(content)
  const connectionGeneration = getRuntimeEnvironmentConnectionGeneration(target.environmentId)
  const status = await getRuntimeFileMutationStatus(target, pairing.revision)
  if (!status.capabilities?.includes(STAGED_FILE_SAVE_RUNTIME_CAPABILITY)) {
    throw tooLargeForHost()
  }
  const send = <TResult>(method: string, sendParams: unknown, timeoutMs = CHUNK_TIMEOUT_MS) =>
    callRuntimeRpc<TResult>(target, method, sendParams, {
      timeoutMs,
      expectedEnvironmentPairingRevision: pairing.revision,
      expectedEnvironmentRuntimeId: status.runtimeId,
      beforeSend: () => {
        pairing.assertCurrent()
        // Another socket can't continue this save: the host ties it to the one that began it.
        if (
          getRuntimeEnvironmentConnectionGeneration(target.environmentId) !== connectionGeneration
        ) {
          throw new RuntimeConnectionChangedError()
        }
        if (method !== STAGED_FILE_SAVE_METHODS.abort) {
          beforeSend?.()
        }
      }
    })
  const { saveId } = await send<{ saveId: string }>(
    STAGED_FILE_SAVE_METHODS.begin,
    { ...params, totalBytes: bytes.length },
    15_000
  )
  try {
    for (let offset = 0; offset < bytes.length; offset += STAGED_FILE_SAVE_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, offset + STAGED_FILE_SAVE_CHUNK_BYTES)
      await send(STAGED_FILE_SAVE_METHODS.chunk, {
        saveId,
        offset,
        contentBase64: bytesToBase64(chunk)
      })
    }
    return parseFileWriteResult(
      await send(
        STAGED_FILE_SAVE_METHODS.commit,
        { saveId, ...(precondition ? { diskPrecondition: precondition } : {}) },
        COMMIT_TIMEOUT_MS
      )
    )
  } catch (error) {
    // Best effort: an idle save is dropped by the host anyway.
    void send(STAGED_FILE_SAVE_METHODS.abort, { saveId }).catch(() => {})
    throw error
  }
}
