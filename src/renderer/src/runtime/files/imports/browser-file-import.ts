import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { joinPath } from '@/lib/path'
import { deconflictCopyName } from '#shared/file-import/import-copy-name'
import { FILE_BYTES_WRITE_CHUNK_BYTES } from '#shared/file-write/file-bytes-write'
import { readRuntimeHostContact } from '../../hosts/connections/runtime-host-contact-regained'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { runtimePathExists } from '../metadata/runtime-file-metadata-client'
import { callRuntimeFileMutation } from '../mutations/runtime-file-mutation-rpc'
import { removeRuntimeTempFile } from '../mutations/runtime-temp-file-removal'
import type { RuntimeFileOperationArgs } from '../runtime-file-client-types'
import {
  getRemoteFileArgs,
  joinRuntimeRelativePath,
  withSshMutationExpectation
} from '../runtime-file-routing'
import { runtimeSiblingTempPath } from '../runtime-sibling-temp-path'

/** Uploads a file held by this browser tab under a free name; returns the path it was saved at. */
export async function importBrowserFileToRuntime(
  context: RuntimeFileOperationArgs,
  file: File,
  destinationDir: string,
  assertCurrent?: () => void
): Promise<string> {
  const destination = getRemoteFileArgs(context, destinationDir)
  if (!destination) {
    throw new Error('Destination is outside the active runtime worktree')
  }
  const { target } = destination
  const pairing = captureRuntimeEnvironmentRequestRevision(target.environmentId)
  const contactAtStart = readRuntimeHostContact(target.environmentId)
  const name = await deconflictCopyName(file.name, (candidate) =>
    runtimePathExists(context, joinPath(destinationDir, candidate), pairing)
  )
  const finalRelativePath = joinRuntimeRelativePath(
    destination.relativePath,
    name,
    context.worktreePath
  )
  const tempRelativePath = runtimeSiblingTempPath(finalRelativePath, 'upload')
  const owner = withSshMutationExpectation(context, { worktree: destination.worktreeSelector })
  try {
    let offset = 0
    do {
      const chunk = await file.slice(offset, offset + FILE_BYTES_WRITE_CHUNK_BYTES).arrayBuffer()
      await callRuntimeFileMutation(
        target,
        'files.writeBase64Chunk',
        {
          ...owner,
          relativePath: tempRelativePath,
          contentBase64: encodeBase64Bytes(new Uint8Array(chunk)),
          append: offset > 0
        },
        30_000,
        pairing,
        assertCurrent
      )
      offset += FILE_BYTES_WRITE_CHUNK_BYTES
    } while (offset < file.size)
    await callRuntimeFileMutation(
      target,
      'files.commitUpload',
      { ...owner, tempRelativePath, finalRelativePath },
      30_000,
      pairing,
      assertCurrent
    )
  } catch (error) {
    const temp = { ...owner, relativePath: tempRelativePath, recursive: false }
    const host = { target, expectedEnvironmentPairingRevision: pairing }
    await removeRuntimeTempFile(host, temp, contactAtStart, () =>
      callRuntimeFileMutation(target, 'files.delete', temp, 15_000, pairing)
    )
    throw error
  }
  return joinPath(destinationDir, name)
}
