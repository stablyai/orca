import { encodeBase64Bytes } from '@/lib/base64-bytes'
import {
  FILE_BYTES_SAVE_UPDATE_REQUIRED_MESSAGE,
  FILE_BYTES_WRITE_CHUNK_BYTES,
  FILE_REPLACE_WITH_UPLOAD_METHOD,
  FILE_REPLACE_WITH_UPLOAD_RUNTIME_CAPABILITY,
  type FileBytesWritePrecondition
} from '../../../../../shared/file-write/file-bytes-write'
import {
  parseFileWriteResult,
  type FileWriteResult
} from '../../../../../shared/file-write/file-write-disk-precondition'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import type { RuntimeFileOperationArgs } from '../runtime-file-client-types'
import {
  callRuntimeFileMutation,
  callRuntimeFileMutationWithCapabilities
} from './runtime-file-mutation-rpc'
import { readRuntimeHostContact } from '../../hosts/connections/runtime-host-contact-regained'
import { removeRuntimeTempFile } from './runtime-temp-file-removal'
import {
  localAccess,
  assertLocalFilesystemFallbackAllowed,
  getRemoteFileArgs,
  withSshMutationExpectation
} from '../runtime-file-routing'
import { runtimeSiblingTempPath } from '../runtime-sibling-temp-path'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'

/**
 * Replaces a binary file atomically, refused when its bytes no longer hash to the precondition's.
 * A remote host gets the bytes in chunks beside the file, then swaps them in with one call; a
 * host too old to swap is refused before anything is written.
 */
export async function writeRuntimeFileBytes(
  context: RuntimeFileOperationArgs,
  filePath: string,
  bytes: Uint8Array,
  access: LocalFileAccess | undefined,
  precondition: FileBytesWritePrecondition,
  /** Runs at the last moment before the bytes replace the file; throwing aborts the write. */
  beforeSend?: (provenRuntimeId?: string) => void
): Promise<FileWriteResult> {
  const remoteArgs = getRemoteFileArgs(context, filePath)
  if (!remoteArgs) {
    assertLocalFilesystemFallbackAllowed(context)
    const write = window.api.fs.writeFileBytes
    if (!write) {
      throw new Error(FILE_BYTES_SAVE_UPDATE_REQUIRED_MESSAGE)
    }
    beforeSend?.()
    return parseFileWriteResult(
      await write(
        withSshMutationExpectation(context, {
          filePath,
          bytes,
          connectionId: context.connectionId,
          ...localAccess(context.connectionId, access),
          diskPrecondition: precondition
        })
      )
    )
  }
  const { target } = remoteArgs
  const pairing = captureRuntimeEnvironmentRequestRevision(target.environmentId)
  const contactAtStart = readRuntimeHostContact(target.environmentId)
  const tempRelativePath = runtimeSiblingTempPath(remoteArgs.relativePath, 'save')
  const params = withSshMutationExpectation(context, { worktree: remoteArgs.worktreeSelector })
  const chunk = (offset: number) => ({
    ...params,
    relativePath: tempRelativePath,
    contentBase64: encodeBase64Bytes(bytes.subarray(offset, offset + FILE_BYTES_WRITE_CHUNK_BYTES)),
    append: offset > 0
  })
  let runtimeId: string | undefined
  let chunk0Sent = false
  try {
    await callRuntimeFileMutationWithCapabilities(
      target,
      'files.writeBase64Chunk',
      async (capabilities) => {
        if (!capabilities.includes(FILE_REPLACE_WITH_UPLOAD_RUNTIME_CAPABILITY)) {
          return { missingCapability: new Error(FILE_BYTES_SAVE_UPDATE_REQUIRED_MESSAGE) }
        }
        return { params: chunk(0) }
      },
      30_000,
      pairing,
      (provenRuntimeId) => {
        beforeSend?.(provenRuntimeId)
        runtimeId = provenRuntimeId
        chunk0Sent = true
      }
    )
    for (
      let offset = FILE_BYTES_WRITE_CHUNK_BYTES;
      offset < bytes.length;
      offset += FILE_BYTES_WRITE_CHUNK_BYTES
    ) {
      await callRuntimeFileMutation(
        target,
        'files.writeBase64Chunk',
        chunk(offset),
        30_000,
        pairing,
        undefined,
        runtimeId
      )
    }
    return parseFileWriteResult(
      await callRuntimeFileMutation(
        target,
        FILE_REPLACE_WITH_UPLOAD_METHOD,
        {
          ...params,
          tempRelativePath,
          finalRelativePath: remoteArgs.relativePath,
          bytesPrecondition: precondition
        },
        30_000,
        pairing,
        beforeSend,
        runtimeId
      )
    )
  } catch (error) {
    if (chunk0Sent) {
      // The host removes the temp file once it swaps; a failed upload leaves it here.
      const temp = { ...params, relativePath: tempRelativePath, recursive: false }
      const host = { target, expectedEnvironmentPairingRevision: pairing }
      await removeRuntimeTempFile(host, temp, contactAtStart, () =>
        callRuntimeFileMutation(target, 'files.delete', temp, 15_000, pairing)
      )
    }
    throw error
  }
}
