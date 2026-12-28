import * as z from 'zod'
import {
  parseFileWriteResult,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../../src/shared/file-write/file-write-disk-precondition'
import {
  STAGED_FILE_SAVE_CHUNK_BYTES,
  STAGED_FILE_SAVE_METHODS
} from '../../../../src/shared/file-write/staged-file-save'
import { encodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { stagedFileAbort, stagedFileChunk } from '../staged-file-transfer-operations'
import { fileWriteReplySchema } from './file-preview-reply-schema'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'

const stagedSaveBegin = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.preview-staged-save-begin',
    method: STAGED_FILE_SAVE_METHODS.begin,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('staged-save-begun', z.looseObject({ saveId: z.string() }))
  })
)

const stagedSaveCommit = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.preview-staged-save-commit',
    method: STAGED_FILE_SAVE_METHODS.commit,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('file-write-result', fileWriteReplySchema)
  })
)

type Target = { worktree: string; relativePath: string; expectedExecutionHostId: 'local' }

export async function saveMobileWorktreeFileStaged(
  client: MobileFilePreviewRpcSender,
  target: Target,
  bytes: Uint8Array,
  diskPrecondition: FileWriteDiskPrecondition,
  isCurrent?: () => boolean
): Promise<FileWriteResult> {
  const assertCurrent = () => {
    if (isCurrent?.() === false) {
      throw new Error('Save canceled')
    }
  }
  assertCurrent()
  const { saveId } = stagedSaveBegin.interpret(
    await stagedSaveBegin.request(
      client,
      { ...target, totalBytes: bytes.byteLength },
      { timeoutMs: 15_000 }
    )
  )
  try {
    for (let offset = 0; offset < bytes.length; offset += STAGED_FILE_SAVE_CHUNK_BYTES) {
      assertCurrent()
      const chunk = bytes.subarray(offset, offset + STAGED_FILE_SAVE_CHUNK_BYTES)
      stagedFileChunk.interpret(
        await stagedFileChunk.request(
          client,
          { saveId, offset, contentBase64: encodeBase64Bytes(chunk) },
          { timeoutMs: 30_000 }
        )
      )
    }
    assertCurrent()
    return parseFileWriteResult(
      stagedSaveCommit.interpret(
        await stagedSaveCommit.request(client, { saveId, diskPrecondition }, { timeoutMs: 60_000 })
      )
    )
  } catch (error) {
    // Best effort. The host drops abandoned stages after disconnect or expiry.
    void stagedFileAbort.request(client, { saveId }).catch(() => {})
    throw error
  }
}
