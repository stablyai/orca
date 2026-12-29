import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod } from '../../core'
import {
  FileSaveAbort,
  FileSaveBegin,
  FileSaveChunk,
  FileSaveCommit,
  FileUploadCommit
} from '#shared/rpc-contract/filesystem/files-staged-save-params'
import {
  MOBILE_STAGED_FILE_SAVE_MAX_BYTES,
  STAGED_FILE_SAVE_METHODS,
  STAGED_FILE_UPLOAD_METHODS
} from '#shared/file-write/staged-file-save'

// Saves belong to the socket that began them; in-process callers share one owner.
const owner = (connectionId: string | undefined) => connectionId ?? 'in-process'

export const FILE_STAGED_SAVE_METHODS = [
  defineMethod({
    name: STAGED_FILE_SAVE_METHODS.begin,
    permission: 'workspace',
    share: 'not-shared',
    // A phone's oversized text save; gated on files.mobile-write-staged.v1.
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileSaveBegin,
    handler: async (
      params,
      { runtime, connectionId, clientKind }
    ): Promise<RpcResultByMethod['files.saveBegin']> => {
      if (clientKind === 'mobile') {
        if (params.expectedExecutionHostId !== 'local') {
          throw new Error('Mobile staged saves require a local worktree owner')
        }
        if (params.totalBytes > MOBILE_STAGED_FILE_SAVE_MAX_BYTES) {
          throw new Error('staged_save_limit')
        }
      }
      return runtime.stagedFileSaves.begin(owner(connectionId), params)
    }
  }),
  defineMethod({
    name: STAGED_FILE_SAVE_METHODS.chunk,
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'own', hostWindow: 'none' }
    },
    params: FileSaveChunk,
    handler: async (params, { runtime, connectionId }) => {
      await runtime.stagedFileSaves.append(
        owner(connectionId),
        params.saveId,
        params.offset,
        Buffer.from(params.contentBase64, 'base64')
      )
      return { ok: true }
    }
  }),
  defineMethod({
    name: STAGED_FILE_SAVE_METHODS.commit,
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'own', hostWindow: 'none' }
    },
    params: FileSaveCommit,
    handler: async (params, { runtime, connectionId, clientKind, callerScope }) => {
      if (clientKind === 'mobile' && params.diskPrecondition?.requireLosslessUtf8 !== true) {
        throw new Error('Mobile staged saves require a lossless UTF-8 disk precondition')
      }
      return runtime.stagedFileSaves.commit(
        owner(connectionId),
        params.saveId,
        params.diskPrecondition,
        callerScope?.kind === 'bot-share'
      )
    }
  }),
  defineMethod({
    name: STAGED_FILE_UPLOAD_METHODS.begin,
    permission: 'workspace',
    share: 'not-shared',
    // Upload into a workspace folder; gated on files.upload.staged.v1.
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileSaveBegin,
    handler: async (params, { runtime, connectionId }) =>
      runtime.stagedFileSaves.begin(owner(connectionId), params, 'upload')
  }),
  defineMethod({
    name: STAGED_FILE_UPLOAD_METHODS.commit,
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'own', hostWindow: 'none' }
    },
    params: FileUploadCommit,
    handler: async (params, { runtime, connectionId }) => {
      await runtime.stagedFileSaves.commitUpload(owner(connectionId), params.saveId)
      return { ok: true }
    }
  }),
  defineMethod({
    name: STAGED_FILE_SAVE_METHODS.abort,
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'own', hostWindow: 'none' }
    },
    params: FileSaveAbort,
    handler: async (params, { runtime, connectionId }) => {
      await runtime.stagedFileSaves.abort(owner(connectionId), params.saveId)
      return { ok: true }
    }
  })
]
