import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  createRuntimePath,
  writeRuntimeFile
} from '@/runtime/files/mutations/runtime-file-mutation-client'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import {
  FILE_WRITE_OK,
  type FileWriteResult
} from '../../../../../shared/file-write/file-write-disk-precondition'

// Claim the name with wx even on older hosts that would strip a write precondition.
export async function createUntitledFileOnDisk(
  context: RuntimeFileOperationArgs,
  filePath: string,
  content: string | null,
  assertCurrent: () => void
): Promise<FileWriteResult> {
  assertCurrent()
  try {
    await createRuntimePath(context, filePath, 'file')
  } catch (error) {
    if (error instanceof Error && /EEXIST|already exists/i.test(error.message)) {
      return { ok: false, diskConflict: 'changed' }
    }
    throw error
  }
  if (!content) {
    assertCurrent()
    return FILE_WRITE_OK
  }
  try {
    assertCurrent()
    return await writeRuntimeFile(
      context,
      filePath,
      content,
      undefined,
      {
        expectedSignature: getDiskBaselineSignature(''),
        requireLosslessUtf8: true
      },
      assertCurrent
    )
  } catch (cause) {
    // Another writer may already own the path, so leave it intact.
    const reason = displayIpcErrorMessage(cause instanceof Error ? cause.message : String(cause))
    throw new Error(`An empty file may remain at “${filePath}”. ${reason ?? 'Write failed.'}`, {
      cause
    })
  }
}
