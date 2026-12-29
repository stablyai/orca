/**
 * A remote text save too large for one request: chunks go to a temp in the host's private staging
 * folder, and the commit writes the target in place under the host's disk precondition, as a
 * one-request save does. Pinned to one runtime connection, because the host ties a save to the
 * socket that began it.
 */
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import {
  FILE_WRITE_OK,
  parseFileWriteResult,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../../../shared/file-write/file-write-disk-precondition'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '#shared/remote-runtime/remote-runtime-client-error-classification'
import {
  STAGED_FILE_SAVE_CHUNK_BYTES,
  STAGED_FILE_SAVE_METHODS,
  STAGED_FILE_SAVE_RUNTIME_CAPABILITY
} from '../../../../../shared/file-write/staged-file-save'
import {
  fencedRuntimeConnectionGeneration,
  getRuntimeEnvironmentConnectionGeneration
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  callRuntimeFileMutationWithCapabilities,
  RuntimeConnectionChangedError
} from './runtime-file-mutation-rpc'
import {
  diskHoldsWrittenContent,
  type RemoteFileContext
} from './runtime-file-write-disk-precondition'
import { bytesToBase64 } from '../reads/runtime-paged-file-read'

const CHUNK_TIMEOUT_MS = 30_000
const COMMIT_TIMEOUT_MS = 60_000

/** `params` is the one-request write's params: worktree, relative path and ownership fields. */
export async function writeRemoteFileStaged(
  context: RemoteFileContext,
  filePath: string,
  params: Record<string, unknown>,
  content: string,
  precondition: FileWriteDiskPrecondition | undefined,
  tooLargeForHost: () => Error,
  beforeSend?: (provenRuntimeId?: string) => void,
  /** See `writeRuntimeFile`: a matching read-back is not proof for every writer. */
  recoverLostReply = false
): Promise<FileWriteResult> {
  const { target } = context
  const bytes = new TextEncoder().encode(content)
  const pairingRevision = captureRuntimeEnvironmentRequestRevision(target.environmentId)
  let connectionGeneration = getRuntimeEnvironmentConnectionGeneration(target.environmentId)
  let runtimeId: string | undefined
  const { saveId } = await callRuntimeFileMutationWithCapabilities<
    RpcResultByMethod['files.saveBegin']
  >(
    target,
    STAGED_FILE_SAVE_METHODS.begin,
    async (capabilities) => {
      // An older host keeps today's refusal: it can't take more than one request's worth.
      if (!capabilities.includes(STAGED_FILE_SAVE_RUNTIME_CAPABILITY)) {
        return { missingCapability: tooLargeForHost() }
      }
      return { params: { ...params, totalBytes: bytes.length } }
    },
    15_000,
    pairingRevision,
    (provenRuntimeId) => {
      beforeSend?.(provenRuntimeId)
      runtimeId = provenRuntimeId
      connectionGeneration = getRuntimeEnvironmentConnectionGeneration(target.environmentId)
    },
    context.expectedEnvironmentRuntimeId
  )
  const send = <TResult>(
    method: RpcMethodName,
    sendParams: unknown,
    timeoutMs = CHUNK_TIMEOUT_MS,
    onBeforeSend?: () => void
  ) =>
    callRuntimeRpc<TResult>(target, method, sendParams, {
      timeoutMs,
      expectedEnvironmentPairingRevision: pairingRevision,
      ...(runtimeId !== undefined ? { expectedEnvironmentRuntimeId: runtimeId } : {}),
      beforeSend: () => {
        // Another socket can't continue this save: the host ties it to the one that began it.
        const held = fencedRuntimeConnectionGeneration(
          target.environmentId,
          connectionGeneration,
          runtimeId
        )
        if (held === null) {
          throw new RuntimeConnectionChangedError()
        }
        connectionGeneration = held
        onBeforeSend?.()
      }
    })
  let commitSent = false
  try {
    for (let offset = 0; offset < bytes.length; offset += STAGED_FILE_SAVE_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, offset + STAGED_FILE_SAVE_CHUNK_BYTES)
      await send(STAGED_FILE_SAVE_METHODS.chunk, {
        saveId,
        offset,
        contentBase64: bytesToBase64(chunk)
      })
    }
    // The target changes only at the commit, so that is "the last moment before sending".
    return parseFileWriteResult(
      await send(
        STAGED_FILE_SAVE_METHODS.commit,
        { saveId, ...(precondition ? { diskPrecondition: precondition } : {}) },
        COMMIT_TIMEOUT_MS,
        () => {
          beforeSend?.(runtimeId)
          commitSent = true
        }
      )
    )
  } catch (error) {
    // Best effort: an idle save is dropped by the host anyway.
    void send(STAGED_FILE_SAVE_METHODS.abort, { saveId }).catch(() => {})
    // Why: a reply lost to the transport may follow a commit that landed, as for a one-request save.
    if (
      recoverLostReply &&
      commitSent &&
      isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error)) &&
      (await diskHoldsWrittenContent(context, filePath, content, pairingRevision, {
        refuseReplacementCharacter: true
      }))
    ) {
      return FILE_WRITE_OK
    }
    throw error
  }
}
